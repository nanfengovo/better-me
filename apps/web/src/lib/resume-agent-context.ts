import {
  checkRewriteFactPreservation,
  createDefaultResumeView,
  ExperienceSchema,
  extractMetricFromText,
  FactClaimSchema,
  isResumeProfileVisible,
  isResumeSectionVisible,
  PersonalStatementSchema,
  ProfileSchema,
  projectResume,
  ResumeImportSourceSchema,
  ResumeViewSchema,
  resolveResumeFactBase,
  snapshotResumeFacts,
  type FactBase,
  type FactOwnership,
  type ProjectedResume,
  type ResumeView,
  type RewritePreservationReport,
} from "@better-me/core";
import type {
  CareerDiagnosticSnapshot,
  CompanionInterviewNote,
  HarvestedProjectEvidence,
  ResumeEditContext,
  ResumeProposalTarget,
  ResumeRefactorPlanCard,
} from "@better-me/agent-contracts";
import {
  auditBilingualAndCredentialConsistency,
  crossAuditResumeAgainstRepos,
} from "./resume-forensic-audit";
import { DocumentSchema, type BetterMeDocument } from "@better-me/storage";
import { loadSensitiveTermRules, scanResumeSensitiveTerms, type SensitiveTermHit, type SensitiveTermRule } from "./local-privacy-guard";
import type { FactAuditQuickDecision, ProactiveFactAuditItem } from "./proactive-resume-intake";
import { writingProjectSourceKey, writingSources, writingTargetKey, type WritingSource } from "./resume-copilot";

export type ResumeProposalWrite = {
  targetRef: ResumeProposalTarget;
  originalText: string;
  proposedText: string;
  /** Optional contribution ownership level to record on the target claim. */
  ownership?: FactOwnership;
  /** Optional private interview defense script saved as `kind: "interview"` (excluded from PDF/DOCX exports). */
  companionInterviewNote?: CompanionInterviewNote;
  /** Optional user-confirmed supplement texts that may also ground numbers in `proposedText`. */
  additionalFactTexts?: readonly string[];
  /** Explicit human override after reviewing novel numbers flagged by the Fact-Preservation Guard. */
  allowNovelNumbers?: boolean;
};

export type ResumeProposalApplyResult =
  | { ok: true; document: BetterMeDocument }
  | { ok: false; reason: "conflict" | "invalid" }
  | { ok: false; reason: "novel_numbers"; novelNumbers: string[] };

/** Run the deterministic `_novel_numbers` fact-preservation guard on a proposed resume rewrite. */
export function auditResumeProposal(proposal: Pick<ResumeProposalWrite, "originalText" | "proposedText" | "additionalFactTexts">): RewritePreservationReport {
  return checkRewriteFactPreservation({
    sourceText: proposal.originalText,
    candidateText: proposal.proposedText,
    additionalFactTexts: proposal.additionalFactTexts,
  });
}

export type CompanionResumeSummary = {
  headline?: string;
  skills?: string[];
  recentExperience?: string;
};

/** Project only non-contact fields from the active, already-filtered resume view. */
export function createCompanionResumeSummary(resume: ProjectedResume | null | undefined): CompanionResumeSummary | undefined {
  if (!resume) return undefined;

  const headline = resume.profile.headline?.trim();
  const skills = [...new Set((resume.skills ?? []).map((skill) => skill.trim()).filter(Boolean))];
  const recentExperience = resume.experiences.map((experience) => {
    const period = experience.start ? `(${experience.start} – ${experience.end ?? "Now"})` : "";
    const role = [experience.org, experience.title, period].map((value) => value.trim()).filter(Boolean).join(" · ");
    const claims = experience.claims
      .map((claim) => claim.text.trim())
      .filter(Boolean)
      .map((claim) => `- ${claim}`);
    return [role, ...claims].filter(Boolean).join("\n");
  }).filter(Boolean).join("\n\n");

  const summary: CompanionResumeSummary = {};
  if (headline) summary.headline = headline;
  if (skills.length) summary.skills = skills;
  if (recentExperience) summary.recentExperience = recentExperience;
  return Object.keys(summary).length ? summary : undefined;
}

function computeTenureMonths(start: string | undefined, end: string | null | undefined, referenceYm: string): number | undefined {
  if (!start || !/^\d{4}-(0[1-9]|1[0-2])$/.test(start)) return undefined;
  const effectiveEnd = end && /^\d{4}-(0[1-9]|1[0-2])$/.test(end) ? end : referenceYm;
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em] = effectiveEnd.split("-").map(Number);
  if (sy === undefined || sm === undefined || ey === undefined || em === undefined) return undefined;
  const diff = (ey - sy) * 12 + (em - sm) + 1;
  return diff >= 0 ? diff : undefined;
}

function scrubContactTokens(text: string, resolved: FactBase): string {
  let out = text;
  const names = [resolved.profile.displayName.zh, resolved.profile.displayName.en].filter(
    (v): v is string => Boolean(v && v.trim().length > 1),
  );
  for (const name of names) {
    out = out.split(name.trim()).join("[Candidate]");
  }
  out = out.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]");
  out = out.replace(/(?:\+?\d{1,3}[\s-]?)?(?:1[3-9]\d{9}|\d{3}[\s.-]\d{4}[\s.-]\d{4})/g, "[redacted-phone]");
  return out.trim();
}

/**
 * Deterministic, zero-LLM, PII-free diagnostic snapshot so Career Copilot can spot
 * tenure gaps, short stints, header anti-patterns, `on-site` stigma, education wording,
 * and layout overflow that would otherwise be invisible in normalized claim arrays.
 */
export function buildCareerDiagnosticSnapshot(
  resolved: FactBase,
  view: ResumeView,
  projected: ProjectedResume = projectResume(resolved, view),
  referenceDate = new Date().toISOString().slice(0, 10),
  harvestedProjects?: readonly HarvestedProjectEvidence[],
): CareerDiagnosticSnapshot {
  const referenceYm = /^\d{4}-(0[1-9]|1[0-2])/.test(referenceDate)
    ? referenceDate.slice(0, 7)
    : new Date().toISOString().slice(0, 7);

  const hasPhotoVisible = Boolean(projected.profile.avatarUrl);
  const headerAntiPatterns: string[] = [];
  const timelineSignals: string[] = [];
  const onsiteStigmaSignals: string[] = [];
  const educationSignals: string[] = [];
  const portfolioAssets: string[] = [];

  const inspectedHeaderSources = [
    projected.profile.headline ?? "",
    ...(resolved.profile.traits ?? []),
    ...(projected.profile.targetRoles ?? []),
    ...(resolved.importSource?.unparsedLines ?? []),
  ]
    .map((item) => scrubContactTokens(item, resolved))
    .filter(Boolean);
  const combinedHeaderText = inspectedHeaderSources.join(" | ");

  if (hasPhotoVisible && (view.locale === "en" || (resolved.profile.constraints ?? []).some((c) => /外企|外资|foreign|mnc/i.test(c)))) {
    headerAntiPatterns.push("简历当前开启了证件照/头像展示 (Photo visible)，欧美及规范外企英文简历反歧视合规要求删除照片");
  }
  if (/\b(?:male|female|gender|married|single)\b|\b(?:age\s*[:：]?\s*\d{2}|\d{2}\s*years?\s*old)\b|(?:性别|年龄|\d{2}\s*岁)/i.test(combinedHeaderText)) {
    headerAntiPatterns.push("页眉/个人标签包含性别或年龄敏感信息 (如 Male / Age)，不符合外企英文简历规范，建议删除");
  }
  const salaryTagMatch = combinedHeaderText.match(/salary\s*[:：]?\s*\d+\s*[-–~]\s*\d+\s*k|\b\d{2}\s*[-–~]\s*\d{2}\s*k\b|期望薪资\s*[:：]?\s*\S+/i);
  const salaryExpectationTag = salaryTagMatch?.[0]
    ?? (resolved.profile.salaryRange ? `${resolved.profile.salaryRange.minK}-${resolved.profile.salaryRange.maxK}K ${resolved.profile.salaryRange.currency}` : undefined);
  if (salaryTagMatch) {
    headerAntiPatterns.push(`简历抬头直接印有期望薪资标价 (${salaryTagMatch[0]})，易触发初筛价格倒挂淘汰或锁死议价空间，建议从简历正文移除`);
  }
  if (/\b[2-9]\d*\s+year\s+work\s+experience\b/i.test(combinedHeaderText)) {
    headerAntiPatterns.push("英文页眉存在单复数语法瑕疵（year 缺少复数 s）");
  }

  // Page count & trailing sparse page estimation
  const rawImport = resolved.importSource?.rawText ?? "";
  const pageMarkers = rawImport.match(/===\s*PAGE\s+\d+\s*===|\f/gi);
  const totalClaims = projected.experiences.reduce((sum, exp) => sum + exp.claims.length, 0);
  const estimatedPages = pageMarkers && pageMarkers.length >= 2
    ? pageMarkers.length
    : totalClaims > 14 ? 3 : totalClaims >= 6 ? 2 : 1;
  const sparseTrailingPageWarning = estimatedPages >= 3;

  for (const exp of projected.experiences) {
    const months = computeTenureMonths(exp.start, exp.end, referenceYm);
    const periodLabel = `${exp.start} – ${exp.end ?? "Now"}`;
    if (exp.type === "work") {
      const notes: string[] = [];
      if (exp.end === null) {
        notes.push("简历仍标注 Now/在职；若已离职或协商解除，须及时更新截止月份并与最后社保缴纳月严丝合缝");
      }
      if (months !== undefined && months <= 6) {
        notes.push(`仅 ${months} 个月超短期经历，外企第三方背调与 HR 初筛高度敏感，需压缩篇幅并准备去情绪化的中英标准解释口径`);
      } else if (months !== undefined) {
        notes.push(`约 ${months} 个月`);
      }
      timelineSignals.push(`${exp.org} (${exp.title}) | ${periodLabel}${notes.length ? ` — ${notes.join("；")}` : ""}`);

      const expText = [exp.title, exp.projectName ?? "", ...exp.techStack, ...exp.claims.map((c) => c.text)].join(" ");
      const onsiteHits = [
        ...new Set(
          (expText.match(/\bon-site\s+maintenance\b|\bfield\s+support\b|\bon-site\s+deployment\b|驻场|现场运维|现场支持|外派驻点/gi) ?? [])
            .map((hit) => hit.trim()),
        ),
      ];
      if (onsiteHits.length > 0) {
        onsiteStigmaSignals.push(`${exp.org}: 出现现场支持/驻场交付信号词 [${onsiteHits.join(", ")}]，若目标岗位偏好低出差纯研发建议突出架构与工程交付职责`);
      }
    } else if (exp.type === "opensource" || exp.type === "other") {
      portfolioAssets.push(
        `${exp.title} | ${periodLabel} | ${exp.url ? "已附公开代码仓链接" : "未附代码仓链接"} | 技术栈: ${exp.techStack.join(", ") || "未标注"}`,
      );
    } else if (exp.type === "education") {
      const eduNotes: string[] = [];
      if (/大专|专科|职业学院|\bassociate\s+degree\b/i.test(`${exp.org} ${exp.title}`)) {
        eduNotes.push("大专学历：部分大型企业网申 ATS 设有统招本科硬筛线，建议优先匹配看重工程实操与作品集的团队或内推渠道");
      }
      educationSignals.push(`${exp.org} | ${exp.title} | ${periodLabel}${eduNotes.length ? ` — ${eduNotes.join("；")}` : ""}`);
    }
  }

  if (educationSignals.length === 0 && projected.profile.education) {
    educationSignals.push(scrubContactTokens(projected.profile.education, resolved));
  }

  const forensicAudit = auditBilingualAndCredentialConsistency(resolved);
  for (const note of forensicAudit.educationCredentialNotes) {
    if (!educationSignals.includes(note) && educationSignals.length < 8) {
      educationSignals.push(note);
    }
  }

  const repoAuditDetail =
    harvestedProjects && harvestedProjects.length > 0
      ? crossAuditResumeAgainstRepos(resolved, harvestedProjects)
      : undefined;

  return {
    referenceDate,
    ...(resolved.profile.yearsOfExperience !== undefined ? { yearsOfExperience: resolved.profile.yearsOfExperience } : {}),
    ...(projected.profile.location ? { location: scrubContactTokens(projected.profile.location, resolved) } : {}),
    ...(projected.educationSummary ? { educationSummary: scrubContactTokens(projected.educationSummary, resolved) } : {}),
    ...(salaryExpectationTag ? { salaryExpectationTag } : {}),
    ...(resolved.profile.constraints?.length ? { candidateConstraints: resolved.profile.constraints.slice(0, 12) } : {}),
    hasPhotoVisible,
    estimatedPages,
    ...(sparseTrailingPageWarning ? { sparseTrailingPageWarning: true } : {}),
    headerAntiPatterns: headerAntiPatterns.slice(0, 12),
    timelineSignals: timelineSignals.slice(0, 20),
    onsiteStigmaSignals: onsiteStigmaSignals.slice(0, 12),
    educationSignals: educationSignals.slice(0, 8),
    portfolioAssets: portfolioAssets.slice(0, 12),
    ...(forensicAudit.pdfAtsPreflight ? { pdfAtsPreflight: forensicAudit.pdfAtsPreflight } : {}),
    bilingualConflicts: forensicAudit.bilingualConflicts,
    credibilityRisks: forensicAudit.credibilityRisks,
    ...(repoAuditDetail
      ? {
          repoCrossAudit: {
            omittedHighValueProjects: repoAuditDetail.omittedHighValueProjects,
            stackAndTimelineMismatches: repoAuditDetail.stackAndTimelineMismatches,
            understatedMechanisms: repoAuditDetail.understatedMechanisms,
            recommendedTrackOrdering: repoAuditDetail.recommendedTrackOrdering,
          },
        }
      : {}),
  };
}

/** Build the minimal, non-contact context only after the user explicitly enables resume sharing. */
export function createResumeAgentContext(
  factBase: FactBase,
  view: ResumeView,
  projectedOverride?: ProjectedResume,
  referenceDate?: string,
  harvestedProjects?: readonly HarvestedProjectEvidence[],
): ResumeEditContext {
  const resolved = resolveResumeFactBase(factBase, view);
  const projected = projectedOverride ?? projectResume(resolved, view);
  const effectiveRefDate = referenceDate ?? new Date().toISOString().slice(0, 10);
  const referenceYm = effectiveRefDate.slice(0, 7);
  const headlineText = projected.profile.headline;
  // Always target the active view locale so an English rewrite creates/updates `en`
  // instead of falling back across locales and overwriting Chinese source facts.
  const headline = headlineText && isResumeProfileVisible(view, "headline")
    ? {
        targetRef: { kind: "profile_headline" as const, locale: view.locale },
        text: headlineText,
      }
    : undefined;

  const claimsByExperienceId = new Map(
    resolved.experiences.map((exp) => [exp.id, new Map(exp.claims.map((claim) => [claim.id, claim]))]),
  );

  return {
    locale: view.locale,
    profile: {
      ...(headline ? { headline } : {}),
      skills: projected.skills ?? [],
    },
    experiences: projected.experiences
      .filter((experience) => isResumeSectionVisible(view, experience.type === "work" ? "experience" : experience.type === "education" ? "education" : "projects"))
      .map((experience) => {
        const sourceExp = resolved.experiences.find((item) => item.id === experience.id);
        const expClaims = claimsByExperienceId.get(experience.id);
        const tenureMonths = computeTenureMonths(experience.start, experience.end, referenceYm);
        return {
          id: experience.id,
          type: experience.type,
          organization: experience.org,
          title: experience.title,
          start: experience.start,
          end: experience.end,
          ...(tenureMonths !== undefined ? { tenureMonths } : {}),
          ...(experience.projectName ? { projectName: experience.projectName } : {}),
          ...(sourceExp?.ownership ? { ownership: sourceExp.ownership } : {}),
          ...(experience.techStack.length ? { techStack: experience.techStack.slice(0, 40) } : {}),
          ...(experience.url ? { hasPublicRepoUrl: true } : {}),
          claims: expClaims
            ? experience.claims.flatMap((claim) => {
                const source = expClaims.get(claim.id);
                if (!source) return [];
                const effectiveOwnership = source.ownership ?? sourceExp?.ownership;
                return [{
                  targetRef: {
                    kind: "claim_text" as const,
                    experienceId: experience.id,
                    claimId: claim.id,
                    locale: view.locale,
                  },
                  kind: claim.kind,
                  text: claim.text,
                  ...(effectiveOwnership ? { ownership: effectiveOwnership } : {}),
                  ...(source.metric ? { metricConfirmed: source.metric.confirmed } : {}),
                  tags: claim.tags,
                }];
              })
            : [],
        };
      }),
    diagnostics: buildCareerDiagnosticSnapshot(resolved, view, projected, effectiveRefDate, harvestedProjects),
  };
}

const validProfileCache = new WeakMap<object, boolean>();
const validClaimCache = new WeakMap<object, boolean>();
const validExperienceCache = new WeakMap<object, boolean>();
const validImportSourceCache = new WeakMap<object, boolean>();
const validPersonalStatementsCache = new WeakMap<object, boolean>();
const validFactBaseCache = new WeakMap<object, boolean>();
const validResumeViewCache = new WeakMap<object, boolean>();
const validResumeViewsArrayCache = new WeakMap<object, boolean>();
const validRequirementEvidenceCache = new WeakMap<object, boolean>();
const isoDatetimeCheck = DocumentSchema.shape.factBase.shape.updatedAt;

function isValidFactBaseFast(factBase: FactBase): boolean {
  const cached = validFactBaseCache.get(factBase);
  if (cached !== undefined) return cached;
  let ok =
    factBase.schemaVersion === 1 &&
    isoDatetimeCheck.safeParse(factBase.updatedAt).success;
  if (ok) {
    let profileOk = validProfileCache.get(factBase.profile);
    if (profileOk === undefined) {
      profileOk = ProfileSchema.safeParse(factBase.profile).success;
      validProfileCache.set(factBase.profile, profileOk);
    }
    ok = profileOk;
  }
  if (ok && factBase.importSource !== undefined) {
    let importOk = validImportSourceCache.get(factBase.importSource);
    if (importOk === undefined) {
      importOk = ResumeImportSourceSchema.safeParse(factBase.importSource).success;
      validImportSourceCache.set(factBase.importSource, importOk);
    }
    ok = importOk;
  }
  if (ok && factBase.personalStatements !== undefined) {
    let psOk = validPersonalStatementsCache.get(factBase.personalStatements);
    if (psOk === undefined) {
      psOk =
        Array.isArray(factBase.personalStatements) &&
        factBase.personalStatements.length <= 2000 &&
        factBase.personalStatements.every((item) => PersonalStatementSchema.safeParse(item).success);
      validPersonalStatementsCache.set(factBase.personalStatements, psOk);
    }
    ok = psOk;
  }
  if (ok) {
    for (const exp of factBase.experiences) {
      let expOk = validExperienceCache.get(exp);
      if (expOk === undefined) {
        let claimsOk = Array.isArray(exp.claims);
        if (claimsOk) {
          for (const claim of exp.claims) {
            let cOk = validClaimCache.get(claim);
            if (cOk === undefined) {
              cOk = FactClaimSchema.safeParse(claim).success;
              validClaimCache.set(claim, cOk);
            }
            if (!cOk) {
              claimsOk = false;
              break;
            }
          }
        }
        expOk = claimsOk && ExperienceSchema.safeParse({ ...exp, claims: [] }).success;
        validExperienceCache.set(exp, expOk);
      }
      if (!expOk) {
        ok = false;
        break;
      }
    }
  }
  validFactBaseCache.set(factBase, ok);
  return ok;
}

/** Structural WeakMap-memoized equivalent of DocumentSchema.safeParse(doc).success for keystroke hot paths. */
export function isCompleteBetterMeDocument(doc: BetterMeDocument): boolean {
  if (doc.documentId !== undefined && (typeof doc.documentId !== "string" || doc.documentId.length < 1 || doc.documentId.length > 200)) {
    return false;
  }
  if (typeof doc.activeResumeId !== "string" || doc.activeResumeId.length < 1) return false;
  if (!Array.isArray(doc.resumeViews) || doc.resumeViews.length < 1) return false;
  if (!doc.resumeViews.some((view) => view.id === doc.activeResumeId)) return false;
  if (!isValidFactBaseFast(doc.factBase)) return false;

  let viewsOk = validResumeViewsArrayCache.get(doc.resumeViews);
  if (viewsOk === undefined) {
    viewsOk = doc.resumeViews.every((view) => {
      let vOk = validResumeViewCache.get(view);
      if (vOk === undefined) {
        vOk = ResumeViewSchema.safeParse(view).success;
        validResumeViewCache.set(view, vOk);
      }
      return vOk;
    });
    validResumeViewsArrayCache.set(doc.resumeViews, viewsOk);
  }
  if (!viewsOk) return false;

  if (doc.requirementEvidence !== undefined) {
    let evOk = validRequirementEvidenceCache.get(doc.requirementEvidence);
    if (evOk === undefined) {
      evOk = DocumentSchema.shape.requirementEvidence.safeParse(doc.requirementEvidence).success;
      validRequirementEvidenceCache.set(doc.requirementEvidence, evOk);
    }
    if (!evOk) return false;
  }
  return true;
}

function nonIsolatedViewFilterKey(view: ResumeView): string | null {
  if (view.isolatedFactBase) return null;
  return JSON.stringify([
    view.experienceSelection ?? "all",
    view.includedExperienceIds,
    view.claimSelection ?? "all",
    view.includedClaimIds,
    view.sectionOrder,
    view.sectionVisibility ?? null,
    view.profileVisibility ?? null,
  ]);
}

/** Fast writing-source projection without running the 120-line regex diagnostic pass. */
function extractViewWritingSources(
  factBase: FactBase,
  view: ResumeView,
  locale: "zh" | "en",
  projectedOverride?: ProjectedResume,
): WritingSource[] {
  const effectiveView = view.locale === locale ? view : { ...view, locale };
  const resolved = resolveResumeFactBase(factBase, effectiveView);
  const projected = projectedOverride ?? projectResume(resolved, effectiveView);
  const sources: WritingSource[] = [];
  const headlineText = projected.profile.headline;
  if (headlineText && isResumeProfileVisible(effectiveView, "headline")) {
    sources.push({
      targetRef: { kind: "profile_headline", locale },
      text: headlineText,
      label: "个人简介",
    });
  }
  const claimIdsByExp = new Map(
    resolved.experiences.map((exp) => [exp.id, new Set(exp.claims.map((claim) => claim.id))]),
  );
  for (const experience of projected.experiences) {
    const section = experience.type === "work" ? "experience" : experience.type === "education" ? "education" : "projects";
    if (!isResumeSectionVisible(effectiveView, section)) continue;
    const validClaims = claimIdsByExp.get(experience.id);
    if (!validClaims) continue;
    let index = 0;
    for (const claim of experience.claims) {
      if (!validClaims.has(claim.id)) continue;
      index += 1;
      sources.push({
        targetRef: {
          kind: "claim_text",
          experienceId: experience.id,
          claimId: claim.id,
          locale,
        },
        text: claim.text,
        label: `${experience.org} · 要点 ${index}`,
      });
    }
  }
  return sources;
}

export function computeResumeWritingDerived(
  doc: BetterMeDocument,
  activeResume: ResumeView,
  projected: ProjectedResume,
): {
  resumeEditContext: ResumeEditContext;
  inventoryFields: WritingSource[];
  writingContext: WritingSource[];
  agentSources: Array<{ key: string; text: string }>;
} {
  const resumeEditContext = createResumeAgentContext(doc.factBase, activeResume, projected);
  const inventoryFields = writingSources(resumeEditContext);
  const otherLocale = activeResume.locale === "en" ? ("zh" as const) : ("en" as const);
  const otherSources = extractViewWritingSources(doc.factBase, activeResume, otherLocale);

  const writingMap = new Map<string, WritingSource>();
  for (const s of inventoryFields) writingMap.set(writingTargetKey(s.targetRef), s);
  for (const s of otherSources) writingMap.set(writingTargetKey(s.targetRef), s);
  const writingContext = [...writingMap.values()];

  const activeZh = activeResume.locale === "zh" ? inventoryFields : otherSources;
  const activeEn = activeResume.locale === "en" ? inventoryFields : otherSources;
  const sharedViewCache = new Map<string, { zh: WritingSource[]; en: WritingSource[] }>();
  const activeKey = nonIsolatedViewFilterKey(activeResume);
  if (activeKey !== null) {
    sharedViewCache.set(activeKey, { zh: activeZh, en: activeEn });
  }

  const agentSourceMap = new Map<string, { key: string; text: string }>();
  for (const view of doc.resumeViews) {
    let pair: { zh: WritingSource[]; en: WritingSource[] };
    if (view === activeResume) {
      pair = { zh: activeZh, en: activeEn };
    } else {
      const fk = nonIsolatedViewFilterKey(view);
      const hit = fk !== null ? sharedViewCache.get(fk) : undefined;
      if (hit) {
        pair = hit;
      } else {
        pair = {
          zh: extractViewWritingSources(doc.factBase, view, "zh"),
          en: extractViewWritingSources(doc.factBase, view, "en"),
        };
        if (fk !== null) sharedViewCache.set(fk, pair);
      }
    }
    const isoId = view.isolatedFactBase ? view.id : undefined;
    for (const source of pair.zh) {
      const key = writingProjectSourceKey(source.targetRef, isoId);
      agentSourceMap.set(key, { key, text: source.text });
    }
    for (const source of pair.en) {
      const key = writingProjectSourceKey(source.targetRef, isoId);
      agentSourceMap.set(key, { key, text: source.text });
    }
  }

  return {
    resumeEditContext,
    inventoryFields,
    writingContext,
    agentSources: [...agentSourceMap.values()],
  };
}

function isTargetRef(value: unknown, target: ResumeProposalTarget): boolean {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind !== target.kind || candidate.locale !== target.locale) return false;
  if (target.kind === "profile_headline") return true;
  return candidate.kind === "claim_text"
    && candidate.experienceId === target.experienceId
    && candidate.claimId === target.claimId;
}

/** Approving wording authorizes one resume view, never a change to shared facts. */
export function applyResumeProposal(
  document: BetterMeDocument,
  proposal: ResumeProposalWrite,
  now = new Date().toISOString(),
): ResumeProposalApplyResult {
  const { targetRef, originalText, proposedText } = proposal;
  if (!proposedText.trim() || proposedText.length > 12_000) return { ok: false, reason: "invalid" };
  const activeViews = document.resumeViews.filter(view => view.id === document.activeResumeId);
  if (activeViews.length !== 1) return { ok: false, reason: "conflict" };
  const active = activeViews[0]!;
  const source = resolveResumeFactBase(document.factBase, active);
  // The bilingual writing editor may explicitly review either language.
  if (findResumeContextSource(createResumeAgentContext(document.factBase, { ...active, locale: targetRef.locale }), targetRef) !== originalText) return { ok: false, reason: "conflict" };
  if (!proposal.allowNovelNumbers) {
    const preservation = auditResumeProposal(proposal);
    if (!preservation.ok) {
      return { ok: false, reason: "novel_numbers", novelNumbers: preservation.novelNumbers };
    }
  }
  const effective = active.isolatedFactBase ?? snapshotResumeFacts(source, now);
  const finish = (factBase: FactBase): ResumeProposalApplyResult => ({ ok: true, document: {
    ...document, resumeViews: document.resumeViews.map(view => view.id === active.id ? { ...view, isolatedFactBase: factBase, updatedAt: now } : view),
  } });

  if (targetRef.kind === "profile_headline") {
    const currentHeadline = effective.profile.headline;
    if (!currentHeadline) return { ok: false, reason: "conflict" };
    const displayed = targetRef.locale === "en"
      ? (currentHeadline.en?.trim() ? currentHeadline.en : currentHeadline.zh)
      : currentHeadline.zh;
    if (displayed !== originalText) return { ok: false, reason: "conflict" };
    const nextHeadline = targetRef.locale === "zh"
      ? { zh: proposedText, ...(currentHeadline.en ? { en: currentHeadline.en } : {}) }
      : { zh: currentHeadline.zh, en: proposedText };
    const factBase = {
      ...effective,
      updatedAt: now,
      profile: {
        ...effective.profile,
        headline: nextHeadline,
      },
    };
    return finish(factBase);
  }

  const experiences = effective.experiences.filter((item) => item.id === targetRef.experienceId);
  const claims = experiences.length === 1 ? experiences[0]!.claims.filter((item) => item.id === targetRef.claimId) : [];
  if (claims.length !== 1) return { ok: false, reason: "conflict" };
  const existingClaim = claims[0]!;
  const displayedClaim = targetRef.locale === "en"
    ? (existingClaim.text.en?.trim() ? existingClaim.text.en : existingClaim.text.zh)
    : existingClaim.text.zh;
  if (displayedClaim !== originalText) return { ok: false, reason: "conflict" };

  const factBase = {
    ...effective,
    updatedAt: now,
    experiences: effective.experiences.map((item) => {
      if (item.id !== targetRef.experienceId) return item;
      const updatedClaims = item.claims.map((entry) => entry.id !== targetRef.claimId ? entry : {
        ...entry,
        text: { ...entry.text, [targetRef.locale]: proposedText },
        ...(proposal.ownership ? { ownership: proposal.ownership } : {}),
        updatedAt: now,
      });
      if (!proposal.companionInterviewNote?.zh.trim()) {
        return { ...item, claims: updatedClaims };
      }
      const defenseId = `interview-defense-${targetRef.claimId}`;
      const noteText = {
        zh: proposal.companionInterviewNote.zh.trim(),
        ...(proposal.companionInterviewNote.en?.trim() ? { en: proposal.companionInterviewNote.en.trim() } : {}),
      };
      const hasExistingDefense = updatedClaims.some((entry) => entry.id === defenseId);
      const nextClaims = hasExistingDefense
        ? updatedClaims.map((entry) =>
            entry.id === defenseId
              ? { ...entry, kind: "interview" as const, text: noteText, updatedAt: now }
              : entry,
          )
        : [
            ...updatedClaims,
            {
              id: defenseId,
              kind: "interview" as const,
              text: noteText,
              tags: ["companion-defense", targetRef.claimId],
              createdAt: now,
              updatedAt: now,
            },
          ];
      return { ...item, claims: nextClaims };
    }),
  };
  return finish(factBase);
}

/** Persist a user's 1-click inline Fact & Ownership Audit decision directly into `FactBase`. */
export function applyFactAuditDecisionToFactBase(
  factBase: FactBase,
  item: ProactiveFactAuditItem,
  decision: FactAuditQuickDecision,
  now = new Date().toISOString(),
): FactBase {
  return {
    ...factBase,
    updatedAt: now,
    experiences: factBase.experiences.map((exp) => {
      if (exp.id !== item.experienceId) return exp;
      if (!item.claimId) {
        if (decision === "hand_coded" || decision === "team_slice" || decision === "ai_assisted_spec") {
          const mapped: FactOwnership = decision === "hand_coded" ? "hand-coded" : decision === "team_slice" ? "team-slice" : "ai-assisted-spec";
          return { ...exp, ownership: mapped };
        }
        return exp;
      }
      return {
        ...exp,
        claims: exp.claims.map((claim) => {
          if (claim.id !== item.claimId) return claim;
          if (decision === "confirmed_metric") {
            const existingMetric = claim.metric ?? extractMetricFromText(claim.text.zh) ?? (claim.text.en ? extractMetricFromText(claim.text.en) : undefined);
            return {
              ...claim,
              ...(existingMetric ? { kind: "metric" as const, metric: { ...existingMetric, confirmed: true } } : {}),
              updatedAt: now,
            };
          }
          if (decision === "estimate_remove") {
            return {
              ...claim,
              kind: "action" as const,
              metric: undefined,
              tags: [...new Set([...claim.tags, "estimate-needs-rewrite"])],
              updatedAt: now,
            };
          }
          const mapped: FactOwnership = decision === "hand_coded" ? "hand-coded" : decision === "team_slice" ? "team-slice" : "ai-assisted-spec";
          return {
            ...claim,
            ownership: mapped,
            updatedAt: now,
          };
        }),
      };
    }),
  };
}

export interface RefactorCompileGateReport {
  schemaValid: boolean;
  zhEstimatedPages: number;
  enEstimatedPages: number;
  zhClaimCount: number;
  enClaimCount: number;
  targetPageBudget: number;
  withinPageBudget: boolean;
  enPhotoHidden: boolean;
  headerAntiPatterns: string[];
  sensitiveHits: SensitiveTermHit[];
  autoTrimAvailable: boolean;
  companionNotesAdded: number;
}

/**
 * Deterministic Compile & Verification Gate for whole-resume bilingual refactor plans:
 * Builds a candidate `BetterMeDocument` updating `FactBase` (`zh` + `en` + `ownership` + `kind:"interview"` defense notes),
 * ensures both a Chinese primary view and an English `en-ats` view exist, and runs schema + page-budget + ATS + NDA checks.
 */
export function compileAndVerifyRefactorPlan(
  currentDoc: BetterMeDocument,
  plan: Omit<ResumeRefactorPlanCard, "type">,
  selectedModuleIds: ReadonlySet<string>,
  options: {
    autoTrimToBudget?: boolean;
    sensitiveRules?: readonly SensitiveTermRule[];
    now?: string;
  } = {},
): { candidateDoc: BetterMeDocument; report: RefactorCompileGateReport } {
  const now = options.now ?? new Date().toISOString();
  const normalizePlanYm = (raw: string | undefined, fallbackYm: string): string => {
    const trimmed = raw?.trim() ?? "";
    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(trimmed)) return trimmed;
    if (/^\d{4}\.(0[1-9]|1[0-2])$/.test(trimmed)) return trimmed.replace(".", "-");
    if (/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(trimmed)) return trimmed.slice(0, 7);
    return fallbackYm;
  };

  const applyRefactorModulesToFactBase = (
    targetFacts: FactBase,
    requireCasMatch: boolean,
  ): { nextFacts: FactBase; notesAdded: number; insertedExpIds: string[]; insertedClaimIds: string[] } => {
    const draft = structuredClone(targetFacts);
    let notesAdded = 0;
    const insertedExpIds: string[] = [];
    const insertedClaimIds: string[] = [];
    const fallbackYm = /^\d{4}-(0[1-9]|1[0-2])/.test(now) ? now.slice(0, 7) : "2026-01";

    if (plan.headlineProposal && selectedModuleIds.has("__headline__")) {
      const prevHeadline = draft.profile.headline ?? { zh: "" };
      if (!requireCasMatch || !plan.headlineProposal.originalText || prevHeadline.zh === plan.headlineProposal.originalText || prevHeadline.en === plan.headlineProposal.originalText) {
        draft.profile.headline = {
          zh: plan.headlineProposal.zh.trim() || prevHeadline.zh,
          ...(plan.headlineProposal.en?.trim() ? { en: plan.headlineProposal.en.trim() } : prevHeadline.en ? { en: prevHeadline.en } : {}),
        };
      }
    }

    for (const mod of plan.modules) {
      if (!selectedModuleIds.has(mod.id)) continue;

      if (!mod.targetRef && mod.newAddition) {
        const add = mod.newAddition;
        const safeModId = mod.id.replace(/[^A-Za-z0-9_-]/g, "-");
        const newClaimId = `new-claim-${safeModId}`;
        const newClaim = {
          id: newClaimId,
          kind: "action" as const,
          text: {
            zh: mod.proposedZh.trim(),
            ...(mod.proposedEn?.trim() ? { en: mod.proposedEn.trim() } : {}),
          },
          ...(mod.ownership ? { ownership: mod.ownership } : {}),
          tags: [...new Set(["repo-evidence", ...(add.simulationOnly ? ["simulation-verified"] : []), ...(mod.trackFit ?? [])])],
          createdAt: now,
          updatedAt: now,
        };

        const appendDefenseIfPresent = (claims: typeof draft.experiences[number]["claims"]) => {
          if (!mod.companionInterviewNote?.zh.trim()) return claims;
          const defenseId = `interview-defense-${newClaimId}`;
          const noteText = {
            zh: mod.companionInterviewNote.zh.trim(),
            ...(mod.companionInterviewNote.en?.trim() ? { en: mod.companionInterviewNote.en.trim() } : {}),
          };
          if (claims.some((c) => c.id === defenseId)) {
            return claims.map((c) => (c.id === defenseId ? { ...c, kind: "interview" as const, text: noteText, updatedAt: now } : c));
          }
          notesAdded += 1;
          return [
            ...claims,
            {
              id: defenseId,
              kind: "interview" as const,
              text: noteText,
              tags: ["companion-defense", newClaimId],
              createdAt: now,
              updatedAt: now,
            },
          ];
        };

        if (add.kind === "new_claim" && add.experienceId) {
          draft.experiences = draft.experiences.map((exp) => {
            if (exp.id !== add.experienceId) return exp;
            insertedClaimIds.push(newClaimId);
            const mergedClaims = exp.claims.some((c) => c.id === newClaimId)
              ? exp.claims.map((c) => (c.id === newClaimId ? newClaim : c))
              : [...exp.claims, newClaim];
            return {
              ...exp,
              claims: appendDefenseIfPresent(mergedClaims),
            };
          });
          continue;
        }

        if (add.kind === "new_project") {
          const safeProjId = add.sourceProjectId.replace(/[^A-Za-z0-9_-]/g, "-");
          const expId = add.experienceId?.trim() || `exp-repo-${safeProjId}`;
          const startYm = normalizePlanYm(add.periodStart, fallbackYm);
          const rawEnd = add.periodEnd?.trim();
          const endYm = !rawEnd || /^(?:now|present|至今)$/i.test(rawEnd) ? null : normalizePlanYm(rawEnd, startYm);
          const validEnd = endYm !== null && endYm < startYm ? startYm : endYm;
          const titleZh = add.projectTitleZh?.trim() || mod.sectionLabel.trim();
          const titleEn = add.projectTitleEn?.trim() || titleZh;
          const roleZh = add.roleTitleZh?.trim() || (add.simulationOnly ? "核心研发（仿真验证项目）" : "独立/核心开发");
          const roleEn = add.roleTitleEn?.trim() || (add.simulationOnly ? "Developer (Simulation Platform)" : "Developer");

          insertedExpIds.push(expId);
          insertedClaimIds.push(newClaimId);

          const existingIdx = draft.experiences.findIndex((e) => e.id === expId);
          if (existingIdx >= 0) {
            const existing = draft.experiences[existingIdx]!;
            const mergedClaims = existing.claims.some((c) => c.id === newClaimId)
              ? existing.claims.map((c) => (c.id === newClaimId ? newClaim : c))
              : [...existing.claims, newClaim];
            draft.experiences[existingIdx] = {
              ...existing,
              techStack: [...new Set([...existing.techStack, ...(add.techStack ?? [])])],
              claims: appendDefenseIfPresent(mergedClaims),
            };
          } else {
            const newExp = {
              id: expId,
              type: "opensource" as const,
              org: { zh: titleZh, en: titleEn },
              title: { zh: roleZh, en: roleEn },
              projectName: { zh: titleZh, en: titleEn },
              start: startYm,
              end: validEnd,
              ...(mod.ownership ? { ownership: mod.ownership } : {}),
              techStack: add.techStack ?? [],
              claims: appendDefenseIfPresent([newClaim]),
            };
            const firstEduIdx = draft.experiences.findIndex((e) => e.type === "education");
            if (firstEduIdx >= 0) {
              draft.experiences.splice(firstEduIdx, 0, newExp);
            } else {
              draft.experiences.push(newExp);
            }
          }
          continue;
        }
      }

      if (!mod.targetRef) continue;
      if (mod.targetRef.kind === "profile_headline") {
        const prevHeadline = draft.profile.headline ?? { zh: "" };
        if (!requireCasMatch || !mod.originalText || prevHeadline.zh === mod.originalText || prevHeadline.en === mod.originalText) {
          draft.profile.headline = {
            zh: mod.proposedZh.trim() || prevHeadline.zh,
            ...(mod.proposedEn?.trim() ? { en: mod.proposedEn.trim() } : prevHeadline.en ? { en: prevHeadline.en } : {}),
          };
        }
        continue;
      }
      const targetRef = mod.targetRef;
      draft.experiences = draft.experiences.map((exp) => {
        if (exp.id !== targetRef.experienceId) return exp;
        let matchedClaim = false;
        const nextClaims = exp.claims.map((claim) => {
          if (claim.id !== targetRef.claimId) return claim;
          if (requireCasMatch && mod.originalText && claim.text.zh !== mod.originalText && claim.text.en !== mod.originalText) {
            return claim;
          }
          matchedClaim = true;
          const nextZh = mod.proposedZh.trim();
          const metricStillPresent = claim.metric
            ? nextZh.includes(String(claim.metric.value)) || (mod.proposedEn ?? "").includes(String(claim.metric.value))
            : false;
          return {
            ...claim,
            kind: claim.kind === "metric" && !/\d/.test(nextZh) ? ("action" as const) : claim.kind,
            ...(claim.metric && (!/\d/.test(nextZh) || !metricStillPresent) ? { metric: undefined } : {}),
            text: {
              zh: nextZh,
              ...(mod.proposedEn?.trim() ? { en: mod.proposedEn.trim() } : claim.text.en ? { en: claim.text.en } : {}),
            },
            ...(mod.ownership ? { ownership: mod.ownership } : {}),
            updatedAt: now,
          };
        });
        if (matchedClaim && mod.companionInterviewNote?.zh.trim()) {
          const defenseId = `interview-defense-${targetRef.claimId}`;
          const noteText = {
            zh: mod.companionInterviewNote.zh.trim(),
            ...(mod.companionInterviewNote.en?.trim() ? { en: mod.companionInterviewNote.en.trim() } : {}),
          };
          const exists = nextClaims.some((c) => c.id === defenseId);
          if (!exists) notesAdded += 1;
          return {
            ...exp,
            claims: exists
              ? nextClaims.map((c) => (c.id === defenseId ? { ...c, kind: "interview" as const, text: noteText, updatedAt: now } : c))
              : [
                  ...nextClaims,
                  {
                    id: defenseId,
                    kind: "interview" as const,
                    text: noteText,
                    tags: ["companion-defense", targetRef.claimId],
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
          };
        }
        return { ...exp, claims: nextClaims };
      });
    }
    draft.updatedAt = now;
    return {
      nextFacts: draft,
      notesAdded,
      insertedExpIds: [...new Set(insertedExpIds)],
      insertedClaimIds: [...new Set(insertedClaimIds)],
    };
  };

  const compiledBase = applyRefactorModulesToFactBase(currentDoc.factBase, false);
  const baseSource = compiledBase.nextFacts;
  const companionNotesAdded = compiledBase.notesAdded;

  // Preserve view-level `isolatedFactBase` across all resumeViews (applying CAS-matched refactor edits without wiping custom JD tailoring).
  let views = currentDoc.resumeViews.map((v) => {
    const nextExpIds =
      (v.experienceSelection === "selected" || v.includedExperienceIds.length > 0) && compiledBase.insertedExpIds.length > 0
        ? [...new Set([...v.includedExperienceIds, ...compiledBase.insertedExpIds])]
        : v.includedExperienceIds;
    const nextClaimIds =
      (v.claimSelection === "selected" || v.includedClaimIds.length > 0) && compiledBase.insertedClaimIds.length > 0
        ? [...new Set([...v.includedClaimIds, ...compiledBase.insertedClaimIds])]
        : v.includedClaimIds;
    return v.isolatedFactBase
      ? {
          ...v,
          includedExperienceIds: nextExpIds,
          includedClaimIds: nextClaimIds,
          isolatedFactBase: applyRefactorModulesToFactBase(v.isolatedFactBase, v.id !== currentDoc.activeResumeId).nextFacts,
          updatedAt: now,
        }
      : {
          ...v,
          includedExperienceIds: nextExpIds,
          includedClaimIds: nextClaimIds,
          updatedAt: now,
        };
  });
  let zhView = views.find((v) => v.locale === "zh");
  if (!zhView) {
    zhView = {
      ...createDefaultResumeView(baseSource, now),
      id: "view-zh-primary",
      name: "中文主力版",
      locale: "zh",
      templateId: "clean-modern",
      profileVisibility: { education: false, photo: false },
    };
    views = [zhView, ...views];
  }
  let enView = views.find((v) => v.locale === "en");
  if (!enView) {
    enView = {
      ...createDefaultResumeView(baseSource, now),
      id: "view-en-ats",
      name: "English ATS (2-Page)",
      locale: "en",
      templateId: "en-ats",
      resumePreset: "ats-en",
      profileVisibility: { education: false, photo: false, targetRoles: false },
    };
    views = [...views, enView];
  } else {
    enView = {
      ...enView,
      templateId: enView.templateId === "zh-classic" ? "en-ats" : enView.templateId,
      profileVisibility: { ...enView.profileVisibility, photo: false },
    };
    views = views.map((v) => (v.id === enView!.id ? enView! : v));
  }

  const maxClaimsForBudget = plan.targetPageBudget <= 1 ? 6 : plan.targetPageBudget === 2 ? 14 : 22;
  if (options.autoTrimToBudget) {
    const visibleClaims = baseSource.experiences.flatMap((exp) =>
      exp.claims
        .filter((c) => c.kind !== "interview" && c.kind !== "pitfall" && !(c.metric && !c.metric.confirmed))
        .map((c, idx) => ({
          claimId: c.id,
          expType: exp.type,
          tenureMonths: computeTenureMonths(exp.start, exp.end, now.slice(0, 7)) ?? 24,
          indexInExp: idx,
        })),
    );
    if (visibleClaims.length > maxClaimsForBudget) {
      // Prioritize keeping top bullets of core roles; trim trailing bullets of short stints (<=6m) or deep lists (>3 bullets) first.
      const scored = visibleClaims.map((item, globalOrder) => {
        let keepPriority = 100 - item.indexInExp * 12;
        if (item.tenureMonths <= 6 && item.indexInExp >= 2) keepPriority -= 40;
        if (item.indexInExp >= 4) keepPriority -= 30;
        return { ...item, globalOrder, keepPriority };
      });
      const keptIds = new Set(
        scored
          .slice()
          .sort((a, b) => b.keepPriority - a.keepPriority || a.globalOrder - b.globalOrder)
          .slice(0, maxClaimsForBudget)
          .map((item) => item.claimId),
      );
      views = views.map((v) => ({
        ...v,
        claimSelection: "selected" as const,
        includedClaimIds: visibleClaims.filter((c) => keptIds.has(c.claimId)).map((c) => c.claimId),
      }));
      zhView = views.find((v) => v.id === zhView!.id)!;
      enView = views.find((v) => v.id === enView!.id)!;
    }
  }

  const candidateDoc: BetterMeDocument = {
    ...currentDoc,
    factBase: baseSource,
    resumeViews: views,
    activeResumeId: views.some((v) => v.id === currentDoc.activeResumeId) ? currentDoc.activeResumeId : zhView.id,
  };

  const schemaValid = DocumentSchema.safeParse(candidateDoc).success;
  const zhFacts = resolveResumeFactBase(candidateDoc.factBase, zhView);
  const enFacts = resolveResumeFactBase(candidateDoc.factBase, enView);
  const zhProjected = projectResume(zhFacts, zhView);
  const enProjected = projectResume(enFacts, enView);
  const zhDiag = buildCareerDiagnosticSnapshot(zhFacts, zhView, zhProjected);
  const enDiag = buildCareerDiagnosticSnapshot(enFacts, enView, enProjected);

  const zhClaimCount = zhProjected.experiences.reduce((n, e) => n + e.claims.length, 0);
  const enClaimCount = enProjected.experiences.reduce((n, e) => n + e.claims.length, 0);
  const zhEstimatedPages = zhDiag.estimatedPages ?? 1;
  const enEstimatedPages = enDiag.estimatedPages ?? 1;
  const rules = options.sensitiveRules ?? loadSensitiveTermRules();
  const sensitiveHits = [
    ...scanResumeSensitiveTerms(zhProjected, rules),
    ...scanResumeSensitiveTerms(enProjected, rules),
  ];

  return {
    candidateDoc,
    report: {
      schemaValid,
      zhEstimatedPages,
      enEstimatedPages,
      zhClaimCount,
      enClaimCount,
      targetPageBudget: plan.targetPageBudget,
      withinPageBudget: zhEstimatedPages <= plan.targetPageBudget && enEstimatedPages <= plan.targetPageBudget,
      enPhotoHidden: !enDiag.hasPhotoVisible,
      headerAntiPatterns: [...new Set([...zhDiag.headerAntiPatterns, ...enDiag.headerAntiPatterns])],
      sensitiveHits,
      autoTrimAvailable: zhClaimCount > maxClaimsForBudget || enClaimCount > maxClaimsForBudget,
      companionNotesAdded,
    },
  };
}

/** Resolve model-provided targets strictly against fields included in the consented ContextPack. */
export function findResumeContextSource(context: ResumeEditContext, target: ResumeProposalTarget) {
  if (context.profile.headline && isTargetRef(context.profile.headline.targetRef, target)) return context.profile.headline.text;
  for (const experience of context.experiences) {
    const claim = experience.claims.find((entry) => isTargetRef(entry.targetRef, target));
    if (claim) return claim.text;
  }
  return undefined;
}
