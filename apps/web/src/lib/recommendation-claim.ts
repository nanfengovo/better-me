import type { FactClaim } from "@better-me/core";

export type RecommendationClaimKind = "personal-action" | "self-report" | "negative" | "team" | "planned" | "practice" | "unconfirmed";

// A claim is one selectable source. Mixed ownership or polarity requires review before
// attributing any of its tags to this person. A missing affirmative action stays unknown.
export function classifyRecommendationClaim(claim: Pick<FactClaim, "text" | "kind" | "metric">): RecommendationClaimKind {
  const text = [claim.text?.zh, claim.text?.en].filter(Boolean).join(" / ").normalize("NFKC");
  if (claim.kind === "interview" || claim.kind === "pitfall" || (claim.metric && !claim.metric.confirmed)) return "unconfirmed";
  if (/没有|从未|并未|未曾|尚未|没(?:有)?(?:用过|使用|接触|做过|参与|负责|掌握)|未(?:使用|接触|参与|负责|掌握)|不(?:会|熟悉|掌握|具备|擅长)|无.{0,16}(?:经验|经历)|并非本人|不是我|\b(?:never|not|no experience|no exposure|without experience|haven['’]t|hasn['’]t|didn['’]t|don['’]t|can['’]t)\b/i.test(text)) return "negative";
  if (/计划|打算|希望|准备(?:学习|使用|实现)|拟(?:学习|采用)|将(?:会|学习|使用)|\b(?:plan(?:ning)? to|intend to|aim to|would like to|will|aspire to)\b/i.test(text)) return "planned";
  if (/(?:练习|复测|训练营|模拟面试|习题|课程作业)|\b(?:practice|practised|practiced|retest|training exercise|coursework|tutorial)\b/i.test(text) || /^(?:practice|training|retest)$/.test(claim.kind)) return "practice";
  const ownerText = text.replace(/(?:为|给|帮助|支持|跨)(?:整个)?(?:团队|小组|同事|公司)/g, "");
  if (/(?:团队|小组|同事|他人|其他人|别人|我们|供应商)|(?:项目|公司|部门|平台|系统)(?:采用|使用|基于)|\b(?:we|our team|the team|colleagues?|teammates?|the project|the company|the vendor)\b/i.test(ownerText)) return "team";
  if (claim.kind === "user_statement" || /自述|自评|熟悉|熟练|擅长|了解|掌握|\b(?:familiar with|proficient in|skilled in|knowledge of)\b/i.test(text)) return "self-report";
  if (/(?:实现|使用|开发|维护|优化|设计|构建|搭建|部署|负责|主导|完成|排查|修复|交付|编写|验证|实施|集成|重构|测试|降低|提升)|\b(?:implement(?:ed)?|used|built|developed|designed|maintained|deployed|delivered|tested|reduced|improved|led|wrote|fixed|integrated|optimized)\b/i.test(text)) return "personal-action";
  return "unconfirmed";
}
