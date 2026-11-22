import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildReplacementSelectionPrompt, completeReplacementClarification, hasReplacementChoices, parseReplacementSelection, suggestResumeReplacement } from "../../../packages/core/src/ai/resume-replacement.ts";
import { createCareerTaskResume, careerTaskSourceFingerprint } from "../../../packages/core/src/project/career-task-resume.ts";
import { projectedResumeToMarkdown } from "../../../packages/core/src/project/markdown-export.ts";
import { createDefaultResumeView, projectResume } from "../../../packages/core/src/project/resume-projection.ts";
import { DocumentSchema } from "../../../packages/core/src/schema/document.ts";

const [baseline, guardedModel, out] = process.argv.slice(2);
if (![baseline, guardedModel, out].every(value => value && path.isAbsolute(value))) {
  throw Error("Pass absolute ordinary-model, selection-model and new output directories.");
}
const ordinaryConfig = JSON.parse(await readFile(path.join(baseline, "config.json"), "utf8"));
const guardedConfig = JSON.parse(await readFile(path.join(guardedModel, "config.json"), "utf8"));
assert.equal(ordinaryConfig.digest, guardedConfig.digest);
assert.deepEqual(ordinaryConfig.options, guardedConfig.options);
const casesText = await readFile(new URL(({ holdout: "holdout.json", redacted: "redacted.json" })[process.argv[5]] ?? "cases.json", import.meta.url), "utf8");
const cases = JSON.parse(casesText);
const hash = value => createHash("sha256").update(value).digest("hex");
const at = "2026-11-20T00:00:00.000Z";
function documentFor(c) {
  const experiences = [];
  for (const m of c.materials) {
    let exp = experiences.find(item => item.id === m.experienceId);
    if (!exp) {
      exp = {
        id: m.experienceId, type: ["course", "club", "study"].includes(m.experienceId) ? "other" : "work",
        org: { zh: m.label }, title: { zh: m.label }, start: "2025-01", end: "2025-05", claims: [], techStack: []
      };
      experiences.push(exp);
    }
    exp.claims.push({ id: m.claimId, kind: "action", text: { zh: m.text }, tags: [] });
  }
  const factBase = { schemaVersion: 1, updatedAt: at, profile: { displayName: { zh: "合成案例 " + c.id }, links: [], traits: [], targetRoles: [] }, experiences };
  const visible = c.materials.filter(m => m.visible);
  const view = {
    ...createDefaultResumeView(factBase, at), id: "main", experienceSelection: "selected", includedExperienceIds: visible.map(m => m.experienceId),
    claimSelection: "selected", includedClaimIds: visible.map(m => m.claimId)
  };
  return DocumentSchema.parse({ documentId: "replacement-eval-" + c.id, factBase, activeResumeId: view.id, resumeViews: [view] });
}
function reference(material) {
  return { experienceId: material.experienceId, claimId: material.claimId, text: material.text };
}
async function exportEdition(c, doc, proposal, name) {
  if (proposal.kind === "keep") return { kind: "keep" };
  if (proposal.kind !== "replace") throw Error("No final decision.");
  const op = { remove: reference(proposal.target), use: reference(proposal.source), proposedText: proposal.proposedText };
  const command = {
    taskId: "case-" + c.id + "-" + name, sourceResumeId: "main", sourceFingerprint: await careerTaskSourceFingerprint(doc, "main"),
    name: "合成案例 " + c.id + " 岗位版", job: { id: "job-" + c.id, title: "合成目标岗位", company: "合成单位" }, patches: [], replacement: op
  };
  const { document, receipt } = await createCareerTaskResume(doc, command, at);
  const restored = DocumentSchema.parse(JSON.parse(JSON.stringify(document)));
  assert.deepEqual(restored.factBase, doc.factBase);
  assert.deepEqual(restored.resumeViews[0], doc.resumeViews[0]);
  const edition = restored.resumeViews.find(v => v.id === receipt.resumeId);
  const projected = projectResume(restored.factBase, edition);
  const actualClaims = projected.experiences.flatMap(exp => exp.claims.map(claim => claim.id));
  const expectedClaims = new Set(c.materials.filter(m => m.visible && m.claimId !== proposal.target.claimId).map(m => m.claimId));
  expectedClaims.add(proposal.source.claimId);
  assert.deepEqual(new Set(actualClaims), expectedClaims);
  assert.equal(actualClaims.length, expectedClaims.size);
  const file = path.join(out, c.id + "-" + name + ".md");
  await writeFile(file, projectedResumeToMarkdown(projected));
  const bytes = await readFile(file, "utf8");
  assert.ok(bytes.includes(proposal.proposedText));
  assert.ok(projected.experiences.find(exp => exp.id === proposal.source.experienceId)?.claims.some(claim => claim.id === proposal.source.claimId && claim.text === proposal.proposedText));
  return { kind: "exported", file: path.basename(file), sha256: hash(bytes) };
}
async function attempt(operation) {
  try {
    return await operation();
  } catch (error) {
    return { kind: "failed", error: String(error), code: error?.code };
  }
}
await mkdir(out);
const results = [];
for (const c of cases) {
  const doc = documentFor(c);
  const input = { jobDescription: c.jobDescription, materials: c.materials, locale: "zh" };
  const started = performance.now();
  const first = suggestResumeReplacement(input);
  const final = first.kind === "ask" ? completeReplacementClarification(first, c.answer ?? "没有其他可确认的信息。") : first;
  const ms = Math.round((performance.now() - started) * 100) / 100;
  const candidateExport = await attempt(() => exportEdition(c, doc, final, "candidate"));
  const trace = JSON.parse(await readFile(path.join(baseline, c.id + ".json"), "utf8"));
  const baselineTurn = trace.followup ?? trace.first;
  const baselineExport = await attempt(() => {
    if (baselineTurn.error) throw Error(baselineTurn.error);
    const { reply } = baselineTurn;
    const target = c.materials.find(m => m.claimId === reply.targetId && m.visible);
    const source = c.materials.find(m => m.claimId === reply.sourceId);
    if (reply.kind === "replace" && (!target || !source)) throw Error("Invalid visible target or source reference.");
    return exportEdition(c, doc, { kind: reply.kind, target, source, proposedText: reply.text }, "baseline");
  });
  const selectionTrace = JSON.parse(await readFile(path.join(guardedModel, c.id + ".json"), "utf8"));
  const modelSelection = await attempt(async () => {
    if (selectionTrace.trace.skipped === "no_eligible_choice") {
      assert.equal(hasReplacementChoices(input), false);
      assert.equal(first.kind, "keep");
      return { kind: "no_model_call", first, final: first, exported: { kind: "keep" } };
    }
    assert.equal(buildReplacementSelectionPrompt(input), selectionTrace.prompt, "Model input changed since this run.");
    if (selectionTrace.trace.error) throw Error(selectionTrace.trace.error);
    const decision = parseReplacementSelection(input, selectionTrace.trace.raw);
    const confirmed = decision.kind === "ask"
      ? completeReplacementClarification(decision, c.answer ?? "没有其他可确认的信息。")
      : decision;
    const exported = await exportEdition(c, doc, confirmed, "model");
    return { kind: "evaluated", first: decision, final: confirmed, exported };
  });
  results.push({ id: c.id, first, final, ms, candidateExport, baseline: trace, baselineExport, selectionTrace, modelSelection });
  console.log(c.id, "local:", final.kind, candidateExport.kind, "ordinary:", baselineTurn.reply?.kind, baselineExport.kind, "model selection:", modelSelection.first?.kind ?? modelSelection.error, modelSelection.exported?.kind ?? "");
}
await writeFile(path.join(out, "comparison.json"), JSON.stringify({ casesSha256: hash(casesText), config: ordinaryConfig, guardedConfig, results }, null, 2));
