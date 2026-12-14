import {
  checkRewriteFactPreservation, claimsWritingImplementation, extractNumericClaims,
  hasUnbackedStrongerClaims, hasUnbackedWritingScope, isDesignOnlyContribution,
} from "@better-me/core";
import { metricSubjectMismatch } from "../tasks/claim-bindings.js";

const leadership = /主导|领衔|牵头|全权|带领|\b(?:led|owned|architected|spearheaded|directed|headed)\b/iu;
const sole = /独立(?:负责|承担|完成|开发|实现|交付)|独自|一人完成|\b(?:independently|solely|single[- ]handedly|sole owner)\b/iu;
const production = /生产(?:环境|流量|部署|发布|峰值|指标|系统)|线上(?:流量|环境|指标|峰值)|上线|投产|\b(?:prod(?:uction)?|launched|went live|live traffic|go[- ]live)\b/iu;
const shared = /协助|配合|参与|\b(?:assisted|supported|helped|contributed)\b/iu;
const anotherOwner = /(?:由|交给).{0,16}(?:团队|小组|同事|平台组|他人)|(?:团队|同事|平台组)(?:负责|主导)|\b(?:team|colleagues?|vendor)\s+(?:led|owned|handled|deployed)\b|\bby (?:the )?(?:\w+ ){0,3}(?:team|vendor)\b/iu;
const personalUpgrade = /(?:我|你|本人)(?:独立)?(?:负责了|负责整个|承担了|实现了|部署了)|(?:修改|改|换|写|升级|替换|调整)(?:为|成)[\s:：*“"‘「'\x60]*(?:我)?负责|\b(?:you|I)\s+(?:implemented|built|deployed|designed|delivered|were responsible for)\b/iu;
const impact = /(?:显著|大幅|明显|有效)(?:地)?(?:提升|提高|降低|减少|改善)|\b(?:significantly|dramatically|substantially|massively|greatly improved)\b/iu;

// Keep a question or warning from licensing an assertion in the next clause.
// Numeric grouping separators are part of the evidence.
function clauses(text: string) {
  return text.split(/(?<=[。!?;\n])|(?<!\d),|,(?!\d)|\.(?=\s|$)|但是|而是|然而|但|\b(?:but|however)\b/iu)
    .map(part => part.trim()).filter(Boolean);
}

function qualified(clause: string) {
  if (/是否|有无|有没有|待核实|待确认|未确认|无法确认|尚不清楚|不确定|若确实|如果确实|吗\??$|\b(?:whether|unconfirmed|unknown|if verified)\b/iu.test(clause)
    || /^(?:did|were|was|is|are|has|have|can|could)\b.*\?$/iu.test(clause)) return true;
  const negative = clause.search(/不要|不应|不可|不能|避免|切勿|禁止|请勿|并非|没有|从未|并未|尚未|未(?:曾|负责|参与|上线|部署|投产|主导|实测)|非生产|不代表|\b(?:never|not|without|avoid|don['’]t|didn['’]t|non[- ]production)\b/iu);
  if (negative < 0) return false;
  // “Led the rollout without incidents” still asserts ownership.
  const before = clause.slice(0, negative);
  return ![leadership, sole, production, personalUpgrade, impact].some(pattern => pattern.test(before));
}

/** Advice can ask for missing evidence or warn against overstatement. Only
 * affirmative claims may provide support for the same scope in a suggestion. */
export function groundedAdvice(source: string, advice: string, ownership?: string, metricConfirmed?: boolean): boolean {
  const clean = (text: string) => text.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
  if (/(?:^|[^A-Za-z])(?:[XYZ]{1,3}|N|\?+)\s*(?:%|％|倍|ms|QPS)|\[(?:待填|数字|百分比|示例|指标)\]/iu.test(advice)) return false;
  const original = clean(source);
  const proposed = clean(advice);
  if (!proposed || proposed === original) return false;
  // A quoted first-person example can otherwise hide an invented action
  // behind an earlier "unconfirmed" or "please verify" in the same sentence.
  for (const match of proposed.matchAll(/[“「‘"']((?:我(?:本人)?|本人|I\s+)[^”」’"'\n]{3,})[”」’"']/gu)) {
    if (!original.includes(match[1]!)) return false;
  }
  if (!checkRewriteFactPreservation({ sourceText: original, candidateText: proposed }).ok ||
      metricSubjectMismatch(proposed, [original])) return false;

  const support = clauses(original).filter(part => !qualified(part) && !anotherOwner.test(part));
  const limited = ownership === "team-slice" || ownership === "ai-assisted-spec" || shared.test(original);
  const designOnly = ownership === "ai-assisted-spec" || isDesignOnlyContribution([original]);
  const liveEvidence = support.filter(s => production.test(s)).join("\n");
  for (const part of clauses(proposed)) {
    if (qualified(part)) continue;
    if (metricConfirmed === false && extractNumericClaims(part).length) return false;
    if (hasUnbackedWritingScope(part.replace(/\blead with\b/giu, "start with"), [original], [original])) return false;
    if (impact.test(part) && hasUnbackedStrongerClaims(part, [original], [original])) return false;
    if (designOnly && claimsWritingImplementation(part)) return false;
    // A verified staging metric and a separate release do not establish that
    // the same measurement was observed against production traffic.
    if (production.test(part) && (!liveEvidence ||
        !checkRewriteFactPreservation({ sourceText: liveEvidence, candidateText: part }).ok)) return false;
    if (limited && personalUpgrade.test(part) && !support.some(s => personalUpgrade.test(s))) return false;
    if ((leadership.test(part) && !support.some(s => leadership.test(s))) ||
        (sole.test(part) && !support.some(s => sole.test(s)))) return false;
  }
  return true;
}
