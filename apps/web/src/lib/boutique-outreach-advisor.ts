import { getJdMatchReadiness, type ProjectedResume } from "@better-me/core";
import { includesSearchText } from "@better-me/opportunities";
import { describeJobPreferences } from "@better-me/source-adapters/browser-contracts";
import { safeHref } from "./safe-href";

export interface BoutiqueOutreachAssessment {
  educationLabelZh: string;
  educationLabelEn: string;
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
  if (cjk === 0 && enWords >= 3) return "en";
  if (enWords >= 40 && cjk <= 12) return "en";
  if (enWords >= 35 && cjk >= 25) return "bilingual";
  if (enWords > cjk * 1.5 && enWords >= 15) return "en";
  return "zh";
}

// Education advice follows the posting. Company size cannot establish screening policy.
function educationAdvice(gate: BoutiqueOutreachAssessment["educationGate"], evidence = "") {
  switch (gate) {
    case "strict":
      return {
        educationLabelZh: "列有学历要求", educationLabelEn: "Degree requirement listed",
        strategyTipZh: "对照原文核对学历、专业和相关年限。如有差距，先问招聘方能否接受同等经验。",
        strategyTipEn: "Check the degree, field and years of experience. If any differ, ask whether equivalent experience is accepted.",
        questionZh: "请问列出的学历是必要条件吗？是否接受同等经验？",
        questionEn: "Is the stated degree mandatory, or would you consider equivalent experience?",
      };
    case "flexible":
      return {
        educationLabelZh: "学历偏好", educationLabelEn: "Degree preference",
        strategyTipZh: "原文提到学历偏好。确认初筛的最低条件，再选一段能说明相关经验的项目经历。",
        strategyTipEn: "The posting mentions a degree preference. Confirm the minimum criteria and prepare a relevant project example.",
        questionZh: "请问学历是优先考虑项吗？团队更看重哪类相关经验？",
        questionEn: "Is the degree a preference, and what kind of experience matters most to the team?",
      };
    case "friendly":
      if (/(?:大专|专科)及以上/.test(evidence)) return {
        educationLabelZh: "列明专科及以上", educationLabelEn: "College diploma or above",
        strategyTipZh: "原文列出专科及以上。请再核对专业和相关工作年限。",
        strategyTipEn: "The posting lists a college diploma or above. Check the field of study and relevant work experience.",
        questionZh: "请问专科背景的申请人需要满足哪些专业和工作年限要求？",
        questionEn: "Which fields of study and how many years of experience do you look for in applicants with a college diploma?",
      };
      if (/同等|\bequivalent\b/i.test(evidence)) return {
        educationLabelZh: "提到同等经验", educationLabelEn: "Equivalent experience mentioned",
        strategyTipZh: "先确认团队认可的同等经验包括哪些职责和年限，再选对应的项目实例。",
        strategyTipEn: "Ask which responsibilities and how many years count as equivalent experience, then choose a matching example.",
        questionZh: "请问团队如何认定同等经验，尤其是职责范围和相关年限？",
        questionEn: "What responsibilities and how many years would count as equivalent experience for this role?",
      };
      return {
        educationLabelZh: "学历不限或重视技能", educationLabelEn: "Degree optional or skills prioritized",
        strategyTipZh: "按原文核对实际技能和经验要求，准备能说明个人职责的项目实例。",
        strategyTipEn: "Check the skills and experience expected under this degree policy. Prepare an example of your own contribution.",
        questionZh: "请问团队最看重哪类项目经验，面试时会怎样评估相关技能？",
        questionEn: "Which project experience is most relevant, and how do you assess these skills in interviews?",
      };
    case "not-mentioned":
    case "unknown":
      return {
        educationLabelZh: gate === "unknown" ? "学历信息不足" : "未识别到学历要求",
        educationLabelEn: gate === "unknown" ? "Insufficient degree information" : "No degree clause identified",
        strategyTipZh: gate === "unknown"
          ? "请先核对完整岗位说明，再向招聘方确认学历和相关年限。"
          : "当前文本未识别到明确学历要求。先向招聘方确认学历和相关年限。",
        strategyTipEn: gate === "unknown"
          ? "Review the full posting first, then confirm the degree and experience requirements."
          : "No clear degree requirement was identified in this text. Confirm the degree and experience requirements with the recruiter.",
        questionZh: "请问这个岗位有最低学历要求吗？需要几年相关经验？",
        questionEn: "Is there a minimum degree requirement, and how many years of relevant experience do you look for?",
      };
  }
}

function portfolioLink(links: ProjectedResume["profile"]["links"]) {
  for (const link of links) {
    const href = safeHref(link.url);
    if (!href) continue;
    const url = new URL(href);
    if (url.username || url.password || url.search) continue;
    if (/^(?:www\.)?(?:github|gitlab)\.com$/i.test(url.hostname) || /portfolio|作品/i.test(link.label)) return href;
  }
}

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
  const recommendedResumeLocale = jdLanguage === "bilingual" ? (resume?.locale ?? "zh") : jdLanguage;
  const localeMismatch = Boolean(resume && resume.locale !== recommendedResumeLocale);

  // Readiness rejects demo material. Even a ready resume can fall back to its
  // original Chinese text when the English view has no translation for a claim.
  const ready = resume && getJdMatchReadiness(resume).ready ? resume : null;
  const haystack = [job.title, description].join("\n");
  const candidateSkills = [...new Set([
    ...(ready?.skills ?? []),
    ...(ready?.experiences ?? []).flatMap(exp => exp.techStack),
  ].map(s => s.trim()).filter(Boolean))];
  const matchedSkills = candidateSkills.filter(skill => includesSearchText(haystack, skill)).slice(0, 6);
  const scoredClaims = (ready?.experiences ?? [])
    .filter(exp => exp.type !== "education")
    .flatMap(exp => exp.claims.flatMap(claim => {
      const text = claim.text.trim();
      if (!["action", "result", "metric"].includes(claim.kind)) return [];
      if ((claim.kind === "metric" || claim.metric) && !claim.metric?.confirmed) return [];
      const hasHan = /\p{Script=Han}/u.test(text);
      if (ready?.locale === "zh" ? !hasHan : hasHan || !/[a-z]{2,}\s+[a-z]/i.test(text)) return [];
      const score = matchedSkills.filter(skill => includesSearchText(text, skill)).length;
      if (!score) return [];
      const owner = claim.ownership ?? exp.ownership;
      const prefix = owner === "team-slice" ? (ready?.locale === "zh" ? "团队项目 · " : "Team project · ")
        : owner === "ai-assisted-spec" ? (ready?.locale === "zh" ? "AI 辅助项目 · " : "AI-assisted project · ") : "";
      return [{ text: prefix + text, score }];
    })).sort((a, b) => b.score - a.score);
  const highlightClaims = [...new Set(scoredClaims.map(item => item.text))].slice(0, 2);
  const portfolioUrl = portfolioLink(ready?.profile.links ?? []);
  const { questionZh, questionEn, ...advice } = educationAdvice(educationGate, prefs.educationEvidence);
  const name = ready?.profile.displayName?.trim();
  // The manual JD form supplies translated placeholders when those fields are empty.
  const company = /^(?:目标企业|Target Company)$/i.test(job.company.trim()) ? "" : job.company.trim();
  const role = /^(?:目标职位|Target Position)$/i.test(job.title.trim()) ? "" : job.title.trim();
  const outreachZh = [
    "您好，我想了解" + (company || "贵团队") + "的" + (role ? "「" + role + "」岗位。" : "这个岗位。"),
    ...(ready?.locale === "zh" ? highlightClaims.map(text => "• " + text) : []),
    questionZh,
    portfolioUrl,
    name,
  ].filter(Boolean).join("\n");

  const outreachEn = [
    company ? "Hello " + company + " team," : "Hello,",
    role ? "I’m interested in the " + role + " role." : "I’m interested in this role.",
    ready?.locale === "en" && highlightClaims.map(text => "• " + text).join("\n"),
    questionEn,
    portfolioUrl,
    name ? "Best regards,\n" + name : "Thank you.",
  ].filter(Boolean).join("\n\n");

  return {
    ...advice,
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
    outreachZh,
    outreachEn,
  };
}
