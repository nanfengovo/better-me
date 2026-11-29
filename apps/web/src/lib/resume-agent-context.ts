import {
  checkRewriteFactPreservation,
  ExperienceSchema,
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
  type ProjectedResume,
  type ResumeView,
  type RewritePreservationReport,
} from "@better-me/core";
import type { CareerDiagnosticSnapshot, ResumeEditContext, ResumeProposalTarget } from "@better-me/agent-contracts";
import { DocumentSchema, type BetterMeDocument } from "@better-me/storage";
import { writingProjectSourceKey, writingSources, writingTargetKey, type WritingSource } from "./resume-copilot";

export type ResumeProposalWrite = {
  targetRef: ResumeProposalTarget;
  originalText: string;
  proposedText: string;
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
  projected: ProjectedResume,
  referenceDate = new Date().toISOString().slice(0, 10),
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
  if (/\bposition\s*[:：]\s*c#\b|^c#$/i.test(combinedHeaderText)) {
    headerAntiPatterns.push("目标职位头衔过窄 (如 Position: C#)，易被当作单一语言上位机工具人，建议升级为 Full-Stack Software Engineer (.NET / React / Vue)");
  }
  if (/\b\d+\s+year\s+work\s+experience\b/i.test(combinedHeaderText)) {
    headerAntiPatterns.push("英文页眉存在语法瑕疵 ('3 year work experience' 缺少复数 s 或不够地道)");
  }

  // Page count & trailing sparse page estimation
  const rawImport = resolved.importSource?.rawText ?? "";
  const pageMarkers = rawImport.match(/===\s*PAGE\s+\d+\s*===|\f/gi);
  const totalClaims = projected.experiences.reduce((sum, exp) => sum + exp.claims.length, 0);
  const estimatedPages = pageMarkers && pageMarkers.length >= 2
    ? pageMarkers.length
    : totalClaims > 14 ? 3 : totalClaims >= 6 ? 2 : 1;
  const sparseTrailingPageWarning =
    /page\s*3[\s\S]{0,260}?(?:blank|only|education)/i.test(rawImport) ||
    (resolved.importSource?.unparsedLines ?? []).some((line) => /page\s*3/i.test(line)) ||
    estimatedPages >= 3;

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
          (expText.match(/\bon-site\s+maintenance\b|\bon-site\s+manual\s+errors\b|\bon-site\b|\bfield\s+support\b|\bcommissioning\b|\bplc\b|\bsiemens\s+s7\b|\bmodbus(?:\s+tcp)?\b|\bwpf\b|驻场|现场运维|现场调试|上位机/gi) ?? [])
            .map((hit) => hit.trim()),
        ),
      ];
      if (onsiteHits.length > 0) {
        onsiteStigmaSignals.push(`${exp.org}: 出现强工控/现场交付信号词 [${onsiteHits.join(", ")}]，极易被归类为需高频出差驻厂的实施/上位机岗`);
      }
    } else if (exp.type === "opensource" || exp.type === "other") {
      portfolioAssets.push(
        `${exp.title} | ${periodLabel} | ${exp.url ? "已附公开代码仓链接" : "未附代码仓链接"} | 技术栈: ${exp.techStack.join(", ") || "未标注"}`,
      );
    } else if (exp.type === "education") {
      const eduNotes: string[] = [];
      if (/vocation\s+education|大专|专科|职业学院|college/i.test(`${exp.org} ${exp.title}`)) {
        eduNotes.push("大专学历：头部纯美资/欧资大厂正编 ATS 常设统招本科硬筛线，需避开大厂官网盲投，主攻中小外企、外企 China IT 内推/猎头及优质外企驻场");
      }
      if (/vocation\s+education/i.test(exp.title)) {
        eduNotes.push("英文写作 'Vocation Education' 不地道，建议规范改为 'Associate Degree in ...'");
      }
      educationSignals.push(`${exp.org} | ${exp.title} | ${periodLabel}${eduNotes.length ? ` — ${eduNotes.join("；")}` : ""}`);
    }
  }

  if (educationSignals.length === 0 && projected.profile.education) {
    educationSignals.push(scrubContactTokens(projected.profile.education, resolved));
  }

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
  };
}

/** Build the minimal, non-contact context only after the user explicitly enables resume sharing. */
export function createResumeAgentContext(
  factBase: FactBase,
  view: ResumeView,
  projectedOverride?: ProjectedResume,
  referenceDate?: string,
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
          ...(experience.techStack.length ? { techStack: experience.techStack.slice(0, 40) } : {}),
          ...(experience.url ? { hasPublicRepoUrl: true } : {}),
          claims: expClaims
            ? experience.claims.flatMap((claim) => {
                const source = expClaims.get(claim.id);
                if (!source) return [];
                return [{
                  targetRef: {
                    kind: "claim_text" as const,
                    experienceId: experience.id,
                    claimId: claim.id,
                    locale: view.locale,
                  },
                  kind: claim.kind,
                  text: claim.text,
                  tags: claim.tags,
                }];
              })
            : [],
        };
      }),
    diagnostics: buildCareerDiagnosticSnapshot(resolved, view, projected, effectiveRefDate),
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
  const otherSources = writingSources(createResumeAgentContext(doc.factBase, { ...activeResume, locale: otherLocale }));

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
          zh: writingSources(createResumeAgentContext(doc.factBase, { ...view, locale: "zh" })),
          en: writingSources(createResumeAgentContext(doc.factBase, { ...view, locale: "en" })),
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
    experiences: effective.experiences.map((item) => item.id !== targetRef.experienceId ? item : {
      ...item,
      claims: item.claims.map((entry) => entry.id !== targetRef.claimId ? entry : {
        ...entry,
        text: { ...entry.text, [targetRef.locale]: proposedText },
        updatedAt: now,
      }),
    }),
  };
  return finish(factBase);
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
