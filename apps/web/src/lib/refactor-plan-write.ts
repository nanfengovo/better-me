import { inventoryDigest, type HarvestedProjectEvidence, type ResumeRefactorModuleItem } from "@better-me/agent-contracts";
import {
  addsUnsupportedJobTool, pickLocale, projectResume, resolveResumeFactBase, snapshotResumeFacts, type FactBase,
  type Experience, type FactClaim, type ResumeView,
} from "@better-me/core";
import { unsupportedResumeWording } from "@better-me/core/writing-grounding";
import type { BetterMeDocument } from "@better-me/storage";
import type { ResumeRefactorPlanViewData } from "../services/agent-client";
import { additionExperienceId, editionDigest, fieldDigest, refactorProject, refactorProjectDigest, stableId } from "./refactor-plan-source";

export type RefactorBlocker = {
  code: "stale" | "unbound" | "incomplete" | "collision" | "unverified" | "approved" | "unsupported" | "confirmation" | "hidden" | "budget";
  label: string;
  current?: string;
};

export type RefactorReviewOptions = {
  requireBinding?: boolean;
  mountedProjects?: readonly HarvestedProjectEvidence[];
  confirmedAdditionIds?: ReadonlySet<string>;
};

function unsupportedEdit(zh: string, en: string | undefined, original: string) {
  const unsupported = (text: string) => unsupportedResumeWording(text, [original])
    || (original && addsUnsupportedJobTool(text, [original]));
  return unsupported(zh) || (en && unsupported(en));
}

function yearMonth(value?: string) {
  const text = value?.trim() ?? "";
  if (/^\d{4}[-.](0[1-9]|1[0-2])$/.test(text)) return text.replace(".", "-");
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(text);
    if (Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === text) return text.slice(0, 7);
  }
  return undefined;
}

function projectFacts(add: NonNullable<ResumeRefactorModuleItem["newAddition"]>) {
  const start = yearMonth(add.periodStart);
  const end = /^(?:now|present|至今)$/i.test(add.periodEnd?.trim() ?? "") ? null : yearMonth(add.periodEnd);
  const name = add.projectTitleZh?.trim(), role = add.roleTitleZh?.trim();
  if (!name || !role || !start || end === undefined || (end && end < start)) return;
  return {
    start, end,
    projectName: { zh: name, ...(add.projectTitleEn?.trim() ? { en: add.projectTitleEn.trim() } : {}) },
    title: { zh: role, ...(add.roleTitleEn?.trim() ? { en: add.roleTitleEn.trim() } : {}) },
  };
}

function sameText(a: FactClaim["text"], b: FactClaim["text"]) {
  return a.zh === b.zh && a.en === b.en;
}

function claimText(zh: string, en?: string) {
  return { zh: zh.trim(), ...(en?.trim() ? { en: en.trim() } : {}) };
}

/** Stage an all-or-nothing edit. No input object or unrelated view is mutated. */
export function stageRefactor(
  doc: BetterMeDocument, view: ResumeView, plan: ResumeRefactorPlanViewData,
  selected: ReadonlySet<string>, now: string, options: RefactorReviewOptions,
) {
  const source = resolveResumeFactBase(doc.factBase, view);
  const isolated = Boolean(view.isolatedFactBase || view.targetJdId);
  const draft: FactBase = isolated && !view.isolatedFactBase ? snapshotResumeFacts(source) : structuredClone(source);
  const blockers: RefactorBlocker[] = [];
  const binding = plan.refactorBinding;
  const { requireBinding, mountedProjects, confirmedAdditionIds } = options;
  const protectedClaims = new Map<string, string>();
  const addedExperiences = new Set<string>(), addedClaims = new Set<string>();
  const seen = new Set<string>(), targets = new Set<string>();
  let notes = 0;
  const projected = projectResume(source, view);
  const blocked = (code: RefactorBlocker["code"], label: string, current?: string) => {
    blockers.push({ code, label, current });
  };
  const fieldChanged = (id: string, mod?: ResumeRefactorModuleItem) =>
    binding && binding.fields.find(f => f.id === id)?.digest !== fieldDigest(source, mod);
  if (view.careerTaskReceipt) blocked("approved", view.name);
  if ((requireBinding && !binding) || (binding && binding.edition !== editionDigest(doc.documentId, view))) {
    blocked("unbound", view.name);
  }
  const headline = plan.headlineProposal;
  if (headline && selected.has("__headline__")) {
    targets.add("headline");
    if (!headline.originalText || headline.originalText !== projected.profile.headline || fieldChanged("__headline__")) {
      blocked("stale", view.name, projected.profile.headline);
    } else if (unsupportedEdit(headline.zh, headline.en, headline.originalText)) {
      blocked("unsupported", view.name, headline.originalText);
    } else {
      draft.profile.headline = claimText(headline.zh, headline.en?.trim() || draft.profile.headline?.en);
    }
  }

  function attachNote(exp: Experience, claimId: string, mod: ResumeRefactorModuleItem) {
    const note = mod.companionInterviewNote;
    if (!note?.zh.trim()) return;
    const id = "interview-defense-" + claimId;
    const text = claimText(note.zh, note.en);
    const existing = exp.claims.filter(c => c.id === id);
    if (existing.length > 1 || (existing[0] && existing[0].kind !== "interview")) {
      return blocked("collision", mod.sectionLabel);
    }
    if (existing[0]) {
      if (sameText(existing[0].text, text)) return;
      if (mod.newAddition) return blocked("collision", mod.sectionLabel);
      existing[0].text = text;
      existing[0].updatedAt = now;
    } else {
      exp.claims.push({ id, text, kind: "interview", tags: ["companion-defense", claimId], createdAt: now, updatedAt: now });
      notes++;
    }
  }

  for (const mod of plan.modules) {
    if (!selected.has(mod.id)) continue;
    const { newAddition: add, targetRef: target, sectionLabel: label } = mod;
    if (seen.has(mod.id) || mod.id === "__headline__" || (add && target)) {
      blocked("collision", label);
      continue;
    }
    seen.add(mod.id);
    if (mod.sourceVerified === false || (add && mod.sourceVerified !== true) || (requireBinding && mod.sourceVerified !== true)) {
      blocked("unverified", label);
      continue;
    }
    // Recheck the live grant on every compile, including recovered proposals.
    const projectDigest = binding?.fields.find(field => field.id === mod.id)?.projectDigest;
    if ((binding || requireBinding) && (add || mod.evidenceFiles?.length || projectDigest)) {
      const currentGrant = refactorProject(mod, mountedProjects);
      if (!currentGrant || projectDigest !== refactorProjectDigest(mod, currentGrant)) {
        blocked("unverified", label);
        continue;
      }
    }
    if (add) {
      const project = add.kind === "new_project";
      const expId = additionExperienceId(add);
      const id = "new-claim-" + stableId(mod.id);
      const repoEvidenceDigest = inventoryDigest([add.sourceProjectId, expId, mod.id, add.kind,
        Boolean(add.simulationOnly), add.techStack ?? [], mod.trackFit ?? [], mod.ownership]);
      if (fieldChanged(mod.id, mod)) {
        // Only an exact retry of an already persisted addition may see a project
        // that did not exist at proposal time. Never recreate a deleted project.
        const wasAbsent = binding?.fields.find(f => f.id === mod.id)?.digest ===
          fieldDigest({ ...source, experiences: [] }, mod);
        const retry = project && wasAbsent && source.experiences.some(e =>
          e.id === expId && e.claims.some(c => c.id === id && c.repoEvidenceDigest === repoEvidenceDigest));
        if (!retry) { blocked("stale", label); continue; }
      }
      const matches = draft.experiences.filter(exp => exp.id === expId);
      let exp = matches[0];
      if (matches.length > 1 || (project && add.experienceId !== undefined)) {
        blocked("collision", label);
        continue;
      }
      if (project && expId) {
        const facts = projectFacts(add);
        if (!facts) { blocked("incomplete", label); continue; }
        if (exp) {
          if (!exp.projectName || !sameText(exp.projectName, facts.projectName) ||
              !sameText(exp.title, facts.title) || exp.start !== facts.start || exp.end !== facts.end ||
              !exp.claims.some(c => c.tags.includes("repo-evidence"))) {
            blocked("collision", label);
            continue;
          }
        } else {
          exp = { id: expId, type: "opensource", org: facts.projectName, ...facts,
            ...(mod.ownership ? { ownership: mod.ownership } : {}), techStack: add.techStack ?? [], claims: [] };
          const education = draft.experiences.findIndex(e => e.type === "education");
          draft.experiences.splice(education < 0 ? draft.experiences.length : education, 0, exp);
          addedExperiences.add(expId);
        }
      }
      if (!exp || (!project && !projected.experiences.some(e => e.id === expId))) {
        blocked("stale", label);
        continue;
      }
      if (binding || requireBinding) {
        // A repository can establish a mechanism, never a personal outcome or a production milestone.
        if (unsupportedEdit(mod.proposedZh, mod.proposedEn, "")) {
          blocked("unsupported", label);
          continue;
        }
        if (!confirmedAdditionIds?.has(mod.id)) {
          blocked("confirmation", label);
          continue;
        }
      }
      protectedClaims.set(id, label);
      const text = claimText(mod.proposedZh, mod.proposedEn);
      const existing = draft.experiences.flatMap(e => e.claims.filter(c => c.id === id));
      if (existing.length) {
        const prior = existing[0]!;
        if (existing.length !== 1 || !exp.claims.includes(prior) || !prior.tags.includes("repo-evidence") ||
            prior.repoEvidenceDigest !== repoEvidenceDigest || !sameText(prior.text, text) || prior.ownership !== mod.ownership) {
          blocked("collision", label);
          continue;
        }
      } else {
        exp.claims.push({ id, kind: "action", text, repoEvidenceDigest, ...(mod.ownership ? { ownership: mod.ownership } : {}),
          tags: [...new Set(["repo-evidence", ...(add.simulationOnly ? ["simulation-verified"] : []), ...(mod.trackFit ?? [])])],
          createdAt: now, updatedAt: now });
        if (project) exp.techStack = [...new Set([...exp.techStack, ...(add.techStack ?? [])])];
        addedClaims.add(id);
      }
      attachNote(exp, id, mod);
      continue;
    }
    if (!target || !mod.originalText || target.locale !== view.locale) {
      blocked("stale", label);
      continue;
    }
    const key = target.kind === "profile_headline" ? "headline" : JSON.stringify([target.experienceId, target.claimId]);
    if (targets.has(key)) { blocked("collision", label); continue; }
    targets.add(key);
    if (target.kind === "profile_headline") {
      if (mod.originalText !== projected.profile.headline || fieldChanged(mod.id, mod)) {
        blocked("stale", label, projected.profile.headline);
      } else if (unsupportedEdit(mod.proposedZh, mod.proposedEn, mod.originalText)) {
        blocked("unsupported", label, mod.originalText);
      } else {
        draft.profile.headline = claimText(mod.proposedZh, mod.proposedEn?.trim() || draft.profile.headline?.en);
      }
      continue;
    }
    const exps = draft.experiences.filter(e => e.id === target.experienceId);
    const exp = exps[0];
    const claims = exp?.claims.filter(c => c.id === target.claimId) ?? [];
    const current = projected.experiences.find(e => e.id === target.experienceId)?.claims.find(c => c.id === target.claimId)?.text;
    const claim = claims[0];
    if (!exp || !claim || exps.length !== 1 || claims.length !== 1 || fieldChanged(mod.id, mod) ||
        current !== mod.originalText || pickLocale(claim.text, target.locale) !== mod.originalText) {
      blocked("stale", label, current);
      continue;
    }
    const owner = claim.ownership ?? exp.ownership;
    if ((mod.ownership && owner && owner !== mod.ownership) ||
        (!owner && mod.ownership === "hand-coded" && (binding || requireBinding)) ||
        unsupportedEdit(mod.proposedZh, mod.proposedEn, mod.originalText)) {
      blocked("unsupported", label, current);
      continue;
    }
    protectedClaims.set(claim.id, label);
    claim.text = claimText(mod.proposedZh, mod.proposedEn?.trim() || claim.text.en);
    if (claim.kind === "metric" && !/\d/.test(claim.text.zh)) claim.kind = "action";
    if (claim.metric && (!/\d/.test(claim.text.zh) || ![claim.text.zh, mod.proposedEn ?? ""].some(value => value.includes(String(claim.metric!.value))))) {
      delete claim.metric;
    }
    if (mod.ownership) claim.ownership = mod.ownership;
    claim.updatedAt = now;
    attachNote(exp, claim.id, mod);
  }

  const extend = (selection: "selected" | "all" | undefined, ids: string[], added: Set<string>) =>
    (selection === "selected" || (selection === undefined && ids.length)) && added.size ? [...new Set([...ids, ...added])] : ids;
  const next: ResumeView = {
    ...view, updatedAt: now,
    includedExperienceIds: extend(view.experienceSelection, view.includedExperienceIds, addedExperiences),
    includedClaimIds: extend(view.claimSelection, view.includedClaimIds, addedClaims),
    ...(isolated ? { isolatedFactBase: draft } : {}),
  };
  draft.updatedAt = now;
  return { blockers, next, base: isolated ? doc.factBase : draft, notes, protectedClaims };
}
