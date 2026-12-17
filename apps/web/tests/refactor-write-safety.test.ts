import assert from "node:assert/strict";
import test from "node:test";
import { createInitialDocument, type BetterMeDocument } from "@better-me/storage";
import { projectResume } from "@better-me/core";
import { compileAndVerifyRefactorPlan as compile, createResumeAgentContext } from "../src/lib/resume-agent-context";
import { bindRefactorDraft } from "../src/lib/refactor-plan-source";
import { openJobDraft } from "../src/lib/resume-views";
import {
  bindResumeProposalSources, getResumeRefactorReviewPlan,
  type BoundResumeRefactorModuleItem, type ResumeRefactorPlanViewData,
} from "../src/services/agent-client";

const now = "2026-12-15T00:00:00.000Z";
const options = { now, sensitiveRules: [], autoTrimToBudget: true };
const repo = {
  id: "test-repo", name: "Synthetic", relativePath: "demo", detectedStack: [], sourceVerified: true, sourceFileCount: 1,
  engineeringSignals: [{ category: "retry_recovery" as const, label: "重试", summary: "检测到重试", evidenceFiles: ["src/retry.cs"] }],
};
const project = { kind: "new_project" as const, sourceProjectId: repo.id, projectTitleZh: "合成项目", roleTitleZh: "测试", periodStart: "2024-01", periodEnd: "2025-02" };
function addition(id: string, text = id): BoundResumeRefactorModuleItem {
  return { id, sectionLabel: id, proposedZh: text, rationale: "合成测试", sourceVerified: true, newAddition: project };
}
function plan(...modules: BoundResumeRefactorModuleItem[]): ResumeRefactorPlanViewData {
  return { title: "测试改写", modules, targetPageBudget: 1 };
}
function run(doc: BetterMeDocument, ...modules: BoundResumeRefactorModuleItem[]) {
  return compile(doc, plan(...modules), new Set(modules.map(m => m.id)), options);
}
function fixture() {
  const base = createInitialDocument(now);
  base.factBase.profile.headline = { zh: "通用标题", en: "Base" };
  const doc = openJobDraft(base, { id: "job-a", company: "Test", title: "A" });
  const view = doc.resumeViews.at(-1)!;
  view.isolatedFactBase!.profile.headline = { zh: "岗位原稿", en: "Role" };
  return { doc, view, baseId: base.activeResumeId };
}
const headline = { ...plan(), headlineProposal: { originalText: "岗位原稿", zh: "岗位新稿", rationale: "测试" } };
const headerIds = new Set(["__headline__"]);

test("P1 adds to the master without touching another frozen job or overriding its explicit selection", () => {
  const { doc, view, baseId } = fixture();
  view.claimSelection = "selected";
  view.includedClaimIds = [];
  doc.activeResumeId = baseId;
  const before = structuredClone(doc);
  const { candidateDoc } = run(doc, addition("a"));
  assert.deepEqual(doc, before);
  assert.deepEqual(candidateDoc.resumeViews.find(v => v.id === view.id), before.resumeViews.at(-1));
  assert.ok(candidateDoc.factBase.experiences.some(e => e.projectName?.zh === "合成项目"));
});

test("P1 active isolated writes and auto-trimming leave the master unchanged and never re-enable hidden claims", () => {
  const { doc, view } = fixture();
  const exp = view.isolatedFactBase!.experiences[0]!;
  exp.claims = Array.from({ length: 10 }, (_, i) => ({ id: "c" + i, text: { zh: "合成" + i }, kind: "action", tags: [] }));
  view.claimSelection = "selected";
  view.includedClaimIds = exp.claims.slice(1).map(c => c.id);
  const { candidateDoc: next } = compile(doc, headline, headerIds, options);
  assert.deepEqual(next.factBase, doc.factBase);
  assert.deepEqual(next.resumeViews[0], doc.resumeViews[0]);
  const changed = next.resumeViews.find(v => v.id === view.id)!;
  assert.equal(changed.isolatedFactBase!.profile.headline?.zh, "岗位新稿");
  const visible = projectResume(next.factBase, changed).experiences.flatMap(e => e.claims);
  assert.equal(visible.length, 6);
  assert.ok(!visible.some(c => c.id === "c0"));
});

test("P1 stale headline cannot match a different locale or overwrite later edits", () => {
  const { doc, view } = fixture();
  view.isolatedFactBase!.profile.headline = { zh: "手改", en: "岗位原稿" };
  const result = compile(doc, headline, headerIds, options);
  assert.deepEqual(result.candidateDoc, doc);
  assert.equal(result.report.blockers[0]?.code, "stale");
});

test("P1 stale or missing claims prevent the entire selected write, deselection permits valid edits", () => {
  const { doc, view } = fixture();
  const exp = view.isolatedFactBase!.experiences[0]!;
  const id = exp.claims[0]!.id;
  for (const claimId of [id, "removed"]) {
    const item = { ...addition("stale"), newAddition: undefined, originalText: "过期原文",
      targetRef: { kind: "claim_text" as const, experienceId: exp.id, claimId, locale: "zh" as const } };
    const mixed = { ...headline, modules: [item] };
    assert.deepEqual(compile(doc, mixed, new Set(["__headline__", item.id]), options).candidateDoc, doc);
    assert.equal(compile(doc, mixed, headerIds, options).report.blockers.length, 0);
  }
});

test("P1 incomplete or impossible project facts never fabricate a role, dates or a continuing job", () => {
  const doc = createInitialDocument(now);
  for (const patch of [{roleTitleZh: ""}, {periodStart: ""}, {periodEnd: ""}, {periodEnd: "2023-10"},
    {periodStart: "2024-02-31"}, {projectTitleZh: ""}, {experienceId: doc.factBase.experiences[0]!.id}]) {
    const result = run(doc, { ...addition("project"), newAddition: { ...project, ...patch } });
    assert.deepEqual(result.candidateDoc, doc);
    assert.ok(result.report.blockers.length);
  }
  const ok = run(doc, { ...addition("project"), newAddition: { ...project, periodEnd: "至今" } });
  const exp = ok.candidateDoc.factBase.experiences.find(e => e.projectName?.zh === project.projectTitleZh)!;
  assert.equal(exp.end, null);
  assert.equal(exp.title.zh, "测试");
  assert.ok(!exp.title.en);
});

test("P1 Unicode IDs remain distinct, retries are idempotent, and a changed claim is not overwritten", () => {
  const doc = createInitialDocument(now);
  const modules = [addition("要点甲"), addition("要点乙")];
  const next = run(doc, ...modules).candidateDoc;
  const exp = next.factBase.experiences.find(e => e.projectName?.zh === project.projectTitleZh)!;
  assert.deepEqual(exp.claims.map(c => c.text.zh), ["要点甲", "要点乙"]);
  assert.equal(new Set(exp.claims.map(c => c.id)).size, 2);
  const again = run(next, ...modules);
  assert.equal(again.report.blockers.length, 0);
  assert.deepEqual(again.candidateDoc, next);
  exp.claims[0]!.text.zh = "手动更改";
  assert.deepEqual(run(next, ...modules).candidateDoc, next);
  assert.deepEqual(run(doc, addition("dup"), addition("dup", "second")).candidateDoc, doc);
});

test("P2 unverified, missing or ambiguous project evidence cannot enter the reviewable plan", () => {
  const doc = createInitialDocument(now);
  const context = createResumeAgentContext(doc.factBase, doc.resumeViews[0]!);
  const bind = (list: Array<Omit<typeof repo, "sourceVerified"> & {sourceVerified?: boolean}>) => {
    const reply = bindResumeProposalSources({ id: "r", role: "assistant", content: "", actions: [
      { type: "resume_refactor_plan", ...plan(addition("a")) },
    ] }, context, list);
    return getResumeRefactorReviewPlan(reply.actions![0]!);
  };
  assert.ok(bind([repo]));
  for (const list of [[], [{...repo,sourceFileCount:0}], [{...repo,sourceVerified:false}], [{...repo,sourceVerified:undefined}], [repo,repo]]) {
    assert.equal(bind(list), null);
  }
});

test("P1 the local binding survives recovery, stays out of model history, and protects a translation and another edition", async () => {
  const { bindRefactorDraft } = await import("../src/lib/refactor-plan-source");
  const { RecoveryMessageSchema } = await import("../src/lib/advisor-recovery");
  const { chatMessagesForRequest } = await import("../src/services/agent-client");
  const { doc, view } = fixture();
  const reply = bindRefactorDraft({ id: "answer", role: "assistant", content: "test", actions: [
    { type: "resume_refactor_plan", ...headline, headlineProposal: { ...headline.headlineProposal, en: "Bilingual" }, sourceVerified: true },
  ] }, doc);
  const message = RecoveryMessageSchema.parse(JSON.parse(JSON.stringify(reply)));
  const bound = getResumeRefactorReviewPlan(message.actions![0]!)!;
  assert.ok(bound.refactorBinding);
  assert.ok(!JSON.stringify(chatMessagesForRequest([message])).includes("refactorBinding"));
  assert.equal(compile(doc, bound, headerIds, options).report.blockers.length, 0);
  const different = { ...doc, documentId: "other" };
  assert.deepEqual(compile(different, bound, headerIds, options).candidateDoc, different);
  view.isolatedFactBase!.profile.headline!.en = "Changed translation";
  assert.deepEqual(compile(doc, bound, headerIds, options).candidateDoc, doc);
  assert.deepEqual(compile(doc, headline, headerIds, { ...options, requireBinding: true }).candidateDoc, doc);
});

test("P1 a proposal cannot resurrect a project removed after it was bound, or mistake unrelated evidence for a retry", async () => {
  const { bindRefactorDraft } = await import("../src/lib/refactor-plan-source");
  const doc = createInitialDocument(now);
  const boundPlan = (source: BetterMeDocument, item: BoundResumeRefactorModuleItem) =>
    getResumeRefactorReviewPlan(bindRefactorDraft(bindResumeProposalSources({ id: "r", role: "assistant", content: "", actions: [
      {type: "resume_refactor_plan", ...plan(item)},
    ] }, createResumeAgentContext(source.factBase, source.resumeViews[0]!), [repo]), source).actions![0]!)!;
  const apply = (source: BetterMeDocument, bound: ResumeRefactorPlanViewData) =>
    compile(source, bound, new Set(bound.modules.map(m => m.id)), { ...options, requireBinding: true,
      mountedProjects: [repo], confirmedAdditionIds: new Set(bound.modules.map(m => m.id)) });
  const first = boundPlan(doc, addition("one"));
  const withProject = apply(doc, first).candidateDoc;
  assert.equal(apply(withProject, first).report.blockers.length, 0);
  const second = boundPlan(withProject, addition("two"));
  assert.equal(apply(doc, second).report.blockers[0]?.code, "stale");
  const add = { kind: "new_claim" as const, sourceProjectId: "test", experienceId: doc.factBase.experiences[0]!.id };
  const item = { ...addition("single"), newAddition: add };
  const edited = run(doc, item).candidateDoc;
  assert.equal(run(edited, item).report.blockers.length, 0);
  for (const patch of [{sourceProjectId: "other"}, {simulationOnly: true}]) {
    const result = run(edited, { ...item, newAddition: { ...add, ...patch } });
    assert.equal(result.report.blockers[0]?.code, "collision");
    assert.deepEqual(result.candidateDoc, edited);
  }
});

test("P1 inherited ownership cannot be silently changed by an older claim suggestion", async () => {
  const { bindRefactorDraft } = await import("../src/lib/refactor-plan-source");
  const doc = createInitialDocument(now);
  const exp = doc.factBase.experiences[0]!;
  const claim = exp.claims[0]!;
  delete claim.ownership;
  exp.ownership = "hand-coded";
  const item: BoundResumeRefactorModuleItem = { ...addition("edit"), newAddition: undefined, originalText: claim.text.zh,
    targetRef: { kind: "claim_text", experienceId: exp.id, claimId: claim.id, locale: "zh" }, ownership: "hand-coded" };
  const bound = getResumeRefactorReviewPlan(bindRefactorDraft({ id: "r", role: "assistant", content: "", actions: [
    {type: "resume_refactor_plan", ...plan(item)},
  ] }, doc).actions![0]!)!;
  assert.equal(compile(doc, bound, new Set(["edit"]), options).report.blockers.length, 0);
  exp.ownership = "team-slice";
  const result = compile(doc, bound, new Set(["edit"]), options);
  assert.equal(result.report.blockers[0]?.code, "stale");
  assert.deepEqual(result.candidateDoc, doc);
});

test("P1 an approved edition and its receipt are immutable even when active", async () => {
  const { createCareerTaskResume, careerTaskSourceFingerprint } = await import("@better-me/core");
  const doc = createInitialDocument(now);
  const { document, receipt } = await createCareerTaskResume(doc, {
    taskId: "test-approval", sourceResumeId: doc.activeResumeId,
    sourceFingerprint: await careerTaskSourceFingerprint(doc, doc.activeResumeId), name: "投递版", job: { title: "测试" },
    patches: [{ targetRef: { kind: "profile_headline", locale: "zh" }, originalText: doc.factBase.profile.headline!.zh,
      proposedText: "已确认的岗位版本", evidenceIds: ["test"] }],
  });
  const approved = structuredClone(document.resumeViews.find(v => v.id === receipt.resumeId)!);
  const general = run({ ...document, activeResumeId: doc.activeResumeId }, addition("extra"));
  assert.equal(general.report.blockers.length, 0);
  assert.deepEqual(general.candidateDoc.resumeViews.find(v => v.id === receipt.resumeId), approved);
  const active = { ...document, activeResumeId: receipt.resumeId };
  const { applyResumeProposal } = await import("../src/lib/resume-agent-context");
  assert.equal(applyResumeProposal(active, {targetRef:{kind:"profile_headline",locale:"zh"},
    originalText:"已确认的岗位版本",proposedText:"偷偷改写定稿"}).ok,false);
  const result = run(active, addition("extra"));
  assert.equal(result.report.blockers[0]?.code, "approved");
  assert.deepEqual(result.candidateDoc, active);
});

function rewriteFixture() {
  const { doc, view } = fixture();
  const exp = view.isolatedFactBase!.experiences[0]!;
  exp.ownership = "team-slice";
  exp.claims = Array.from({ length: 9 }, (_, i) => ({
    id: "c" + i, kind: "action", tags: [], text: { zh: "参与库存系统的回归测试。" },
  }));
  const modules: BoundResumeRefactorModuleItem[] = exp.claims.map((claim, i) => ({
    id: "m" + i, sectionLabel: "回归测试", originalText: claim.text.zh, proposedZh: "参与库存系统回归测试。",
    rationale: "去掉多余的字", targetRef: { kind: "claim_text", experienceId: exp.id, claimId: claim.id, locale: "zh" },
  }));
  const review = (items = modules) => {
    const reply = bindResumeProposalSources({ id: "r", role: "assistant", content: "", actions: [
      { type: "resume_refactor_plan", ...plan(...items) },
    ] }, createResumeAgentContext(doc.factBase, view), [repo]);
    return getResumeRefactorReviewPlan(bindRefactorDraft(reply, doc).actions![0]!)!;
  };
  return { doc, view, exp, modules, review };
}

test("one-page trimming retains late selected edits and never silently drops a selected module", () => {
  const { doc, view, modules, review } = rewriteFixture();
  const bound = review();
  const { candidateDoc, report } = compile(doc, bound, new Set(["m8"]), { ...options, requireBinding: true });
  assert.deepEqual(report.blockers, []);
  const visible = projectResume(candidateDoc.factBase, candidateDoc.resumeViews.find(v => v.id === view.id)!);
  assert.equal(visible.experiences.flatMap(e => e.claims).find(c => c.id === "c8")?.text, modules[8]!.proposedZh);
  const selected = new Set(modules.map(m => m.id));
  const tooMany = compile(doc, bound, selected, options);
  assert.equal(tooMany.report.blockers[0]?.code, "budget");
  assert.deepEqual(tooMany.candidateDoc, doc);
  assert.deepEqual(compile(doc, bound, selected, { ...options, autoTrimToBudget: false }).report.blockers, []);
});

test("a verified field match cannot invent numbers, production scope or stronger ownership in either language", () => {
  const { doc, review, modules, exp } = rewriteFixture();
  for (const replacement of [
    { proposedZh: "独立主导上线，生产效率提高80%" }, { proposedZh: "参与测试，故障率降低 80%" },
    { proposedEn: "Led regression testing." }, { proposedEn: "Passed 40 test cases." },
    { proposedZh: "负责生产环境回归测试" }, { ownership: "hand-coded" as const },
  ]) {
    const bound = review([{ ...modules[0]!, ...replacement }]);
    const result = compile(doc, bound, new Set(["m0"]), { ...options, requireBinding: true });
    assert.equal(result.report.blockers[0]?.code, "unsupported", JSON.stringify(replacement));
    assert.deepEqual(result.candidateDoc, doc);
  }
  const originalText = "预发布压测中 P95 延迟从 480 ms 降至 190 ms。";
  exp.claims[0]!.text.zh = originalText;
  for (const proposedZh of ["线上 P95 延迟从 480 ms 降至 190 ms。", "P95 延迟从 480 ms 降至 190 ms。"]) {
    const result = compile(doc, review([{ ...modules[0]!, originalText, proposedZh }]), new Set(["m0"]), options);
    assert.equal(result.report.blockers[0]?.code, "unsupported");
  }
  const safe = review([{ ...modules[0]!, originalText, proposedZh: "P95 延迟从 480 ms 降至 190 ms（预发布压测）。" }]);
  assert.deepEqual(compile(doc, safe, new Set(["m0"]), options).report.blockers, []);
});

test("new claims recheck the mounted source and personal confirmation, and stay visible after trimming", () => {
  const { doc, view, exp, review } = rewriteFixture();
  const mod = { ...addition("extra", "补充库存幂等校验测试。"), evidenceFiles: ["src/retry.cs"],
    newAddition: { kind: "new_claim" as const, sourceProjectId: repo.id, experienceId: exp.id } };
  assert.equal(review([{ ...mod, evidenceFiles: ["fake.cs"] }]), null);
  const bound = review([mod]);
  const ids = new Set([mod.id]);
  const check = { ...options, requireBinding: true, mountedProjects: [repo], confirmedAdditionIds: ids };
  const unconfirmed = compile(doc, bound, ids, { ...check, confirmedAdditionIds: new Set() });
  assert.equal(unconfirmed.report.blockers[0]?.code, "confirmation");
  for (const mountedProjects of [[], [{ ...repo, sourceFileCount: 0 }], [{ ...repo, engineeringSignals: [] }]]) {
    assert.equal(compile(doc, bound, ids, { ...check, mountedProjects }).report.blockers[0]?.code, "unverified");
  }
  const { candidateDoc, report } = compile(doc, bound, ids, check);
  assert.deepEqual(report.blockers, []);
  const visible = projectResume(candidateDoc.factBase, candidateDoc.resumeViews.find(v => v.id === view.id)!);
  assert.ok(visible.experiences.flatMap(e => e.claims).some(c => c.text === mod.proposedZh));
  assert.deepEqual(candidateDoc.factBase, doc.factBase);
});

test("single edits preserve the confirmed owner and require personal evidence for scope changes", async () => {
  const { applyResumeProposal } = await import("../src/lib/resume-agent-context");
  const { doc, modules } = rewriteFixture();
  const first = modules[0]!;
  const item = { targetRef: first.targetRef!, originalText: first.originalText!, proposedText: first.proposedZh };
  assert.equal(applyResumeProposal(doc, { ...item, ownership: "hand-coded" }).ok, false);
  const production = { ...item, proposedText: "主导库存系统上线。", allowNovelNumbers: true };
  assert.equal(applyResumeProposal(doc, production).ok, false);
  assert.equal(applyResumeProposal(doc, { ...production, additionalFactTexts: ["我主导库存系统上线。"] }).ok, true);
  assert.equal(applyResumeProposal(doc, { ...item, ownership: "team-slice" }).ok, true);
});

test("a hidden projects section cannot silently swallow a new project when the proposal is accepted", () => {
  const { doc, view, review } = rewriteFixture();
  const selected = new Set(["new"]);
  view.sectionVisibility = { ...view.sectionVisibility, projects: false };
  const result = compile(doc, review([addition("new", "参与库存回归测试。")]), selected, {
    ...options, requireBinding: true, mountedProjects: [repo], confirmedAdditionIds: selected,
  });
  assert.equal(result.report.blockers[0]?.code, "hidden");
  assert.deepEqual(result.candidateDoc, doc);
});

test("single and batch edits cannot invent an unrelated tool or silently promote unknown authorship",async()=>{
  const { applyResumeProposal } = await import("../src/lib/resume-agent-context");
  const {doc,exp,modules,review}=rewriteFixture();
  delete exp.ownership;
  const first=modules[0]!;
  const edit={targetRef:first.targetRef!,originalText:first.originalText!,proposedText:"基于 Kafka 参与库存系统回归测试。"};
  assert.equal(applyResumeProposal(doc,edit).ok,false);
  assert.equal(applyResumeProposal(doc,{...edit,proposedText:first.proposedZh,ownership:"hand-coded"}).ok,false);
  assert.equal(applyResumeProposal(doc,{...edit,additionalFactTexts:["实际基于 Kafka 参与库存系统测试。"]}).ok,true);
  const result=compile(doc,review([{...first,proposedZh:edit.proposedText}]),new Set([first.id]),{...options,requireBinding:true});
  assert.equal(result.report.blockers[0]?.code,"unsupported");
});

test("assistance and benchmark scope survive both Chinese and English rewrites",async()=>{
  const { unsupportedResumeWording:reject } = await import("@better-me/core/writing-grounding");
  assert.equal(reject("负责 Kafka 接入与开发。",["仅协助同事完成 Kafka 接入测试。"]),true);
  assert.equal(reject("负责订单接口，延迟下降三成。",["负责订单接口，压测延迟下降三成。"]),true);
  assert.equal(reject("测试环境延迟从 800 ms 降到 500 ms。",["预发布压测延迟从 800 ms 降到 500 ms。"]),true);
  assert.equal(reject("测试环境压测延迟从 800 ms 降到 500 ms。",["测试环境压测延迟从 800 ms 降到 500 ms。"]),false);
  assert.equal(reject("Developed the order service.",["Assisted with testing the order service."]),true);
  assert.equal(reject("协助同事验证 Kafka 接入。",["仅协助同事完成 Kafka 接入测试。"]),false);
});

test("batch job edits shift surviving styles instead of emphasizing inserted words, without touching the master", () => {
  const { doc, view, exp, modules, review } = rewriteFixture();
  const originalText = "测试库存回归。";
  exp.claims[0]!.text.zh = originalText;
  const key = "claim:c0:zh";
  const style = [{ start: 2, end: 4, bold: true }];
  view.textStyles = { [key]: style, "claim:c1:zh": style };
  const before = structuredClone(doc);
  const write = (proposedZh: string) => compile(doc, review([{ ...modules[0]!, originalText, proposedZh }]),
    new Set(["m0"]), { ...options, requireBinding: true });
  const edited = write("测试订单和库存回归。");
  assert.deepEqual(edited.report.blockers, []);
  const job = edited.candidateDoc.resumeViews.find(v => v.id === view.id)!;
  assert.deepEqual(job.textStyles?.[key], [{ start: 5, end: 7, bold: true }]);
  assert.deepEqual(job.textStyles?.["claim:c1:zh"], style);
  assert.equal(write("测试订单回归。").candidateDoc.resumeViews.find(v => v.id === view.id)?.textStyles?.[key], undefined);
  assert.deepEqual(edited.candidateDoc.resumeViews[0], before.resumeViews[0]);
  assert.deepEqual(doc, before);
});

test("batch headline edits shift both languages in shared editions and preserve frozen job styles", () => {
  const { doc, view, baseId } = fixture();
  doc.activeResumeId = baseId;
  const master = doc.resumeViews.find(v => v.id === baseId)!;
  const keyZh = "profile:headline:zh", keyEn = "profile:headline:en";
  const styles = { [keyZh]: [{ start: 2, end: 4, bold: true }], [keyEn]: [{ start: 0, end: 4, italic: true }] };
  master.textStyles = styles;
  view.textStyles = styles;
  const before = structuredClone(doc);
  const change = { ...headline, headlineProposal: { ...headline.headlineProposal, originalText: "通用标题", zh: "通用岗位标题", en: "New Base" } };
  const { candidateDoc, report } = compile(doc, change, headerIds, options);
  assert.deepEqual(report.blockers, []);
  const shared = candidateDoc.resumeViews.filter(v => !v.isolatedFactBase);
  assert.ok(shared.some(v => v.locale === "en"));
  for (const edition of shared) {
    assert.deepEqual(edition.textStyles?.[keyZh], [{ start: 4, end: 6, bold: true }]);
    assert.deepEqual(edition.textStyles?.[keyEn], [{ start: 4, end: 8, italic: true }]);
  }
  assert.deepEqual(candidateDoc.resumeViews.find(v => v.id === view.id), before.resumeViews.find(v => v.id === view.id));
  assert.deepEqual(doc, before);
});

test("single approvals rebase inline styles before direct reviewed-version persistence and can restore them", async () => {
  const { applyResumeProposal } = await import("../src/lib/resume-agent-context");
  const { doc, view, baseId } = fixture();
  doc.activeResumeId = baseId;
  const master = doc.resumeViews.find(v => v.id === baseId)!;
  const key = "profile:headline:zh";
  master.textStyles = { [key]: [{ start: 2, end: 4, bold: true }] };
  const before = structuredClone(doc);
  const targetRef = { kind: "profile_headline" as const, locale: "zh" as const };
  const originalText = "通用标题", proposedText = "通用岗位标题";
  const result = applyResumeProposal(doc, { targetRef, originalText, proposedText });
  assert.ok(result.ok);
  assert.deepEqual(result.document.resumeViews.find(v => v.id === baseId)?.textStyles?.[key], [{ start: 4, end: 6, bold: true }]);
  assert.deepEqual(result.document.resumeViews.find(v => v.id === view.id), before.resumeViews.find(v => v.id === view.id));
  assert.deepEqual(doc, before);
  const undo = applyResumeProposal(result.document, { targetRef, originalText: proposedText, proposedText: originalText });
  assert.ok(undo.ok);
  assert.deepEqual(undo.document.resumeViews.find(v => v.id === baseId)?.textStyles, before.resumeViews[0]!.textStyles);
});

test("a recovered edit cannot transfer a file citation across projects or changed snapshots", async () => {
  const { RecoveryMessageSchema } = await import("../src/lib/advisor-recovery");
  const { chatMessagesForRequest } = await import("../src/services/agent-client");
  const { doc, view, modules } = rewriteFixture();
  const mod = { ...modules[0]!, evidenceFiles: ["src/retry.cs"] };
  const reply = bindResumeProposalSources({ id: "r", role: "assistant", content: "", actions: [
    { type: "resume_refactor_plan", ...plan(mod) },
  ] }, createResumeAgentContext(doc.factBase, view), [repo]);
  const recovered = RecoveryMessageSchema.parse(JSON.parse(JSON.stringify(bindRefactorDraft(reply, doc))));
  const bound = getResumeRefactorReviewPlan(recovered.actions![0]!)!;
  assert.ok(bound.refactorBinding);
  const ids = new Set([mod.id]);
  const check = { ...options, requireBinding: true };
  const other = { ...repo, id: "another-repo" };
  assert.deepEqual(compile(doc, bound, ids, { ...check, mountedProjects: [repo] }).report.blockers, []);
  for (const mountedProjects of [[other], [{ ...repo, relativePath: "changed" }], [{ ...repo, sourceFileCount: 2 }], [repo, other], []]) {
    const result = compile(doc, bound, ids, { ...check, mountedProjects });
    assert.equal(result.report.blockers[0]?.code, "unverified");
    assert.deepEqual(result.candidateDoc, doc);
  }
  const legacy = structuredClone(bound);
  legacy.refactorBinding!.fields = legacy.refactorBinding!.fields.map(({ id, digest }) => ({ id, digest }));
  assert.equal(compile(doc, legacy, ids, { ...check, mountedProjects: [repo] }).report.blockers[0]?.code, "unverified");
  assert.doesNotMatch(JSON.stringify(chatMessagesForRequest([recovered])), /projectDigest|refactorBinding/);
});

test("new project skills and wording cannot introduce technologies absent from the authorized inventory", () => {
  const { doc, view } = rewriteFixture();
  const granted = { ...repo, detectedStack: ["C# / .NET", "Vue 3"], languageBreakdown: { TypeScript: 2 } };
  const bind = (techStack: string[], proposedZh = "使用 C# 完成库存回归测试。") => {
    const mod = { ...addition("new", proposedZh), newAddition: { ...project, techStack } };
    const reply = bindResumeProposalSources({ id: "r", role: "assistant", content: "", actions: [
      { type: "resume_refactor_plan", ...plan(mod) },
    ] }, createResumeAgentContext(doc.factBase, view), [granted]);
    return getResumeRefactorReviewPlan(bindRefactorDraft(reply, doc).actions![0]!);
  };
  assert.equal(bind(["Kafka"]), null);
  assert.equal(bind(["C#", "made-up-tool"]), null);
  assert.equal(bind(["C#"], "在 Kubernetes 集群中完成库存回归测试。"), null);
  const bound = bind(["C#", ".NET", "Vue 3", "TypeScript"])!;
  const ids = new Set(["new"]);
  const check = { ...options, requireBinding: true, mountedProjects: [granted], confirmedAdditionIds: ids };
  assert.deepEqual(compile(doc, bound, ids, check).report.blockers, []);
  bound.modules[0]!.newAddition!.techStack = ["Kafka"];
  assert.equal(compile(doc, bound, ids, check).report.blockers[0]?.code, "unverified");
});
