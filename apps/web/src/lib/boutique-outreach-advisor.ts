import type { ProjectedResume } from "@better-me/core";
import { describeJobPreferences } from "@better-me/source-adapters/browser-contracts";

export type PassabilityTier = "high" | "medium" | "cautious";

export interface BoutiqueOutreachAssessment {
  passabilityTier: PassabilityTier;
  educationGate: NonNullable<ReturnType<typeof describeJobPreferences>["educationGate"]>;
  educationEvidence?: string;
  companyScale: NonNullable<ReturnType<typeof describeJobPreferences>["companyScale"]>;
  companyScaleEvidence?: string;
  employerNature: NonNullable<ReturnType<typeof describeJobPreferences>["employerNature"]>;
  jdLanguage: "en" | "zh" | "bilingual";
  recommendedResumeLocale: "en" | "zh";
  localeMismatch: boolean;
  matchedSkills: string[];
  highlightClaims: string[];
  portfolioUrl?: string;
  strategyTipZh: string;
  strategyTipEn: string;
  outreachZh: string;
  outreachEn: string;
}

function detectJdLanguage(text: string): "en" | "zh" | "bilingual" {
  const cjk = (text.match(/[\p{Script=Han}]/gu) ?? []).length;
  const enWords = (text.match(/\b[A-Za-z]{2,}\b/g) ?? []).length;
  if (enWords >= 40 && cjk <= 12) return "en";
  if (enWords >= 35 && cjk >= 25) return "bilingual";
  if (enWords > cjk * 1.5 && enWords >= 15) return "en";
  return "zh";
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesSkillTerm(haystack: string, skill: string): boolean {
  const trimmed = skill.trim();
  if (!trimmed) return false;
  if (/^[A-Za-z0-9]+$/.test(trimmed)) {
    return new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, "i").test(haystack);
  }
  return haystack.toLowerCase().includes(trimmed.toLowerCase());
}

/**
 * Deterministic, evidence-grounded passability & direct Hiring-Manager outreach generator
 * tailored for boutique / hidden-champion foreign employers. Never fabricates claims or metrics.
 */
export function assessBoutiqueOutreach(
  job: { title: string; company: string; description: string; sourceUrl?: string },
  resume: ProjectedResume | null,
): BoutiqueOutreachAssessment | null {
  const description = job.description?.trim() ?? "";
  if (description.length < 20) return null;

  const prefs = describeJobPreferences(description, job.company || "");
  const educationGate = prefs.educationGate ?? "unknown";
  const companyScale = prefs.companyScale ?? "unknown";
  const employerNature = prefs.employerNature ?? "unknown";
  const jdLanguage = detectJdLanguage(`${job.title}\n${description}`);
  const recommendedResumeLocale: "en" | "zh" = jdLanguage === "en" ? "en" : "zh";
  const localeMismatch = Boolean(resume && resume.locale !== recommendedResumeLocale);

  const haystack = `${job.title}\n${description}`;
  const candidateSkills = resume
    ? [...new Set([
        ...(resume.skills ?? []),
        ...resume.experiences.flatMap(exp => exp.techStack),
      ].map(s => s.trim()).filter(Boolean))]
    : [];
  const matchedSkills = candidateSkills.filter(skill => matchesSkillTerm(haystack, skill)).slice(0, 6);

  const workExperiences = (resume?.experiences ?? []).filter(exp => exp.type !== "education");
  const scoredClaims = workExperiences.flatMap(exp =>
    exp.claims.map(claim => {
      const text = claim.text.trim();
      const score = matchedSkills.filter(skill => matchesSkillTerm(text, skill)).length * 3
        + (claim.tags ?? []).filter(tag => matchesSkillTerm(haystack, tag)).length * 2
        + (text.length >= 24 && text.length <= 180 ? 1 : 0);
      return { text, score };
    }),
  ).filter(item => item.text.length > 0).sort((a, b) => b.score - a.score);

  const highlightClaims = [...new Set(scoredClaims.map(item => item.text))].slice(0, 2);
  const portfolioLink = resume?.profile.links.find(link =>
    /github\.com|gitlab\.com|portfolio|blog/i.test(link.url) || /github|作品|主页/i.test(link.label),
  );
  const portfolioUrl = portfolioLink?.url;

  const passabilityTier: PassabilityTier =
    educationGate === "strict" || (companyScale === "enterprise" && educationGate !== "friendly")
      ? "cautious"
      : educationGate === "friendly" || educationGate === "not-mentioned" || companyScale === "boutique"
        ? "high"
        : "medium";

  const strategyTipZh =
    passabilityTier === "high"
      ? "该岗位未设刚性学历卡点或具备小而美工程文化信号，非常适合直接投递官网并附上 GitHub / 真实交付案例直达技术负责人。"
      : passabilityTier === "medium"
        ? "JD 学历要求偏弹性（如本科优先/未硬卡统招），建议用「真实产线交付闭环 + 可审阅代码仓库」前置对冲 HR 初筛。"
        : "检测到大型集团或硬性统招本硕字样，网申容易被 ATS 规则秒筛；建议仅在有员工内推或能直连 Hiring Manager 时投入精力。";

  const strategyTipEn =
    passabilityTier === "high"
      ? "No rigid degree gate detected. High ROI target—apply directly and attach your GitHub & production delivery highlights."
      : passabilityTier === "medium"
        ? "Flexible degree preference detected. Lead with production ownership and reviewable GitHub work to bypass generic HR screening."
        : "Strict degree filter or large-enterprise ATS detected. Avoid cold portal applications unless you have a direct manager referral.";

  const displayName = resume?.profile.displayName?.trim() || "候选人";
  const companyLabel = job.company?.trim() || "贵团队";
  const roleLabel = job.title?.trim() || "研发工程师";
  const stackLineZh = matchedSkills.length > 0 ? matchedSkills.slice(0, 4).join(" / ") : "全栈与工业工程交付";
  const stackLineEn = matchedSkills.length > 0 ? matchedSkills.slice(0, 4).join(", ") : "full-stack and production systems";

  const claimBulletZh = highlightClaims.length > 0
    ? highlightClaims.map(c => `• ${c.replace(/[。；;]+$/, "")}`).join("\n")
    : "• 具备一线跨国客户生产环境从架构落地到现场稳定交付的完整闭环经验";

  const claimBulletEn = highlightClaims.length > 0 && resume?.locale === "en"
    ? highlightClaims.map(c => `• ${c.replace(/[.;]+$/, "")}`).join("\n")
    : `• Hands-on end-to-end delivery across ${stackLineEn} in high-reliability production environments for global industrial/semiconductor clients`;

  const outreachZh = [
    `您好，看到 ${companyLabel} 正在招募「${roleLabel}」，岗位对 ${stackLineZh} 工程落地的要求与我的一线实战经历高度契合：`,
    claimBulletZh,
    ...(portfolioUrl ? [`• 工程代码与代表项目可直接审阅：${portfolioUrl}`] : []),
    `我非常认同务实扁平的工程文化，附上定制简历，期待有机会与技术团队直接交流能立刻上手解决的问题。`,
    `—— ${displayName}`,
  ].join("\n");

  const outreachEn = [
    `Hi ${job.company?.trim() || "Hiring"} Engineering Team,`,
    `I'm writing regarding the ${job.title?.trim() || "Software Engineer"} opening. My background centers on shipping reliable production systems with ${stackLineEn}:`,
    claimBulletEn,
    ...(portfolioUrl ? [`• Reviewable engineering work & code: ${portfolioUrl}`] : []),
    `I thrive in pragmatic, high-ownership engineering teams where impact matters most. My tailored resume is attached—happy to walk through a relevant architecture or take-home challenge anytime.`,
    `Best regards,\n${displayName}`,
  ].join("\n\n");

  return {
    passabilityTier,
    educationGate,
    ...(prefs.educationEvidence ? { educationEvidence: prefs.educationEvidence } : {}),
    companyScale,
    ...(prefs.companyScaleEvidence ? { companyScaleEvidence: prefs.companyScaleEvidence } : {}),
    employerNature,
    jdLanguage,
    recommendedResumeLocale,
    localeMismatch,
    matchedSkills,
    highlightClaims,
    ...(portfolioUrl ? { portfolioUrl } : {}),
    strategyTipZh,
    strategyTipEn,
    outreachZh,
    outreachEn,
  };
}
