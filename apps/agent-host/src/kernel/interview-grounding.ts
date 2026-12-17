import type { CareerTaskEvidence } from "@better-me/agent-contracts";
import { hasConflictingContribution } from "@better-me/core/experience-writing";
import { addsUnsupportedJobTool } from "@better-me/core";
import { hasUncitedWritingNumber, unsupportedResumeWording } from "@better-me/core/writing-grounding";
import { supportsJdItem } from "./jd-match.js";
import { editorialText, metricSubjectMismatch } from "../tasks/claim-bindings.js";

export function questionKey(content: string): string {
  return editorialText(content).replace(/\p{Cf}/gu, "").replace(/^请问/u, "").replace(/您/gu,"你").toLowerCase();
}

/** A small optional condition between an identical opening and an
 * identical long question does not constitute a substantive follow-up. */
export function repeatsQuestion(first:string, second:string) {
  const a=questionKey(first),b=questionKey(second);
  if(a===b)return true;
  const [short,long]=a.length<=b.length?[a,b]:[b,a];
  if(short.length<20||short.length===long.length||short.length/long.length<0.72)return false;
  let start=0;
  while(start<short.length&&short[start]===long[start])start++;
  return short.length-start>=14 && long.endsWith(short.slice(start)) &&
    /^(?:如果|假如|当|在|假设|若)/u.test(long.slice(start));
}

const otherOwner = /团队|同事|其他人|他人|小组|我们|\b(?:we|they|team|colleagues?|vendor)\b/iu;
function hasOtherOwner(clause: string) {
  // A beneficiary in “我给团队编写” does not change the actor.
  const actor = clause.replace(/(?:我|本人)(?:给|为|向)(?:团队|同事|小组)|\bfor (?:the |my )?team\b/giu, "");
  return otherOwner.test(actor);
}
const caveat = /尚未|没有|未曾|并未|不曾|不是|并非|不负责|未(?:全部|完全)?通过|未(?:负责|参与|实现|开发|使用|部署|验证|确认|上线)|计划|打算|尚待|不确定|无法确认|\b(?:didn['’]t|not|never|without|planned|proposed|unconfirmed|unknown)\b/iu;
const conditional = /如果|假如|是否|有没有|若|待核实|待确认|请补充|需要说明|\b(?:if|whether|could you clarify|please clarify)\b/iu;
const ownership = /负责|承担|主导|独立|牵头|\b(?:owned|responsible for|led)\b/iu;
const assisted = /参与|协助|配合|\b(?:assisted|helped|contributed|participated)\b/iu;
const implementation = /开发|实现|搭建|构建|\b(?:implemented|built|developed)\b/iu;
const delivered = /增加|添加|编写|接入|改造|重构|修改|修复|\b(?:added|wrote|integrated|refactored|fixed)\b/iu;
const design = /设计|\b(?:designed|architected)\b/iu;
const actions = [
  ownership,
  implementation,
  design,
  /部署|发布|上线|投产|\b(?:deployed|shipped|released|launched)\b/iu,
  /优化|降低|提升|\b(?:optimized|reduced|improved)\b/iu,
  /验证|测试|\b(?:verified|validated|tested)\b/iu,
];

function clauses(text: string) {
  return text.normalize("NFKC").split(/[。;!?\n]|(?<!\d),|,(?!\d)|\.(?=\s|$)|但是|然而|但|\b(?:but|whereas|while)\b/iu)
    .map(part => part.trim()).filter(Boolean);
}

// Retain object words when the subject and verb change. Overlapping Chinese
// pairs distinguish 导入校验 from 导出校验 even though both end in 校验.
const roleActions = [ownership, implementation, design, delivered];
const roleWords = new RegExp(roleActions.map(action => action.source).join("|"), "giu");
const testing = /测试|用例|\b(?:tests?|testing|test cases?)\b/iu;
const passed = /(?:测试|用例|验证|回归|压测).{0,12}通过(?:了|$)|通过了?(?:全部|所有)?(?:测试|用例|验证)$|\b(?:tests?|cases?)\b.*\bpass(?:ed)?\b|\bpassed\b.*\b(?:tests?|cases?)\b/iu;
const allCases = /全部|所有|均|全数|都|100%|\ball\b/iu;
function objectTerms(part: string) {
  const content = part.toLowerCase().replace(roleWords, " ")
    .replace(/(?:[你您](?:提到|实际|具体|主要|直接|是如何)?|候选人|本人|我|团队|同事|没有|请从|开始|了|的|由)|\b(?:the|you|i|a|an|to|and|only|mentioned|said|for|was|were|of)\b/gu, " ");
  return [...content.matchAll(/(?=(\p{Script=Han}{2}))|[a-z]{2,}/gu)].map(match=>match[1] ?? match[0]);
}

function unsupportedAction(part: string, original: string[], support: string[]) {
  if (!roleActions.some(action => action.test(part))) return false;
  const terms = objectTerms(part);
  const eligible = new Set(support);
  const excluded = original.filter(source => !eligible.has(source)).join("\n").toLowerCase();
  const contested = terms.filter(term => excluded.includes(term));
  const sameLanguage = /\p{Script=Han}/u.test(part) === /\p{Script=Han}/u.test(original.join(""));
  const claimedOwnership = ownership.test(part) && original.some(clause => ownership.test(clause));
  return !support.some(source => {
    if (claimedOwnership && !ownership.test(source)) return false;
    if (design.test(part) && !design.test(source)) return false;
    if (implementation.test(part) && !implementation.test(source)
        && (!delivered.test(source) || (testing.test(source) && !testing.test(part)))) return false;
    const candidate = source.toLowerCase();
    if (contested.some(term => !candidate.includes(term))) return false;
    return !terms.length || !sameLanguage || terms.some(term => candidate.includes(term));
  });
}

/** A quote cannot make the rest of a negated or team-owned clause disappear.
 * A distinct personal clause in the same answer can still stand on its own. */
export function unsupportedInterviewRewrite(text: string, answer: string, cited: string[]) {
  if (!text.trim() || hasUncitedWritingNumber(text, [answer], cited)) return true;
  if (text === answer) return false;
  if (hasConflictingContribution(text,answer)) return true;
  // Preserve the same testing condition across Chinese and English plurals.
  const normalize = (value: string) => value.replace(/\b(load|stress) tests\b/giu, "$1 test")
    .replace(/(生产环境|线上|上线)(尚未|没有)(验证|确认|核实)/gu, "$2$3$1");
  if (unsupportedResumeWording(normalize(text), [normalize(answer)]) || metricSubjectMismatch(text, [answer])) return true;

  const original = clauses(answer);
  const own = original.filter(part => !caveat.test(part) && !hasOtherOwner(part));
  for (const part of clauses(text)) {
    if (caveat.test(part) || original.includes(part)) continue;
    const collective = hasOtherOwner(part);
    const support = collective ? original.filter(source => !caveat.test(source))
      : assisted.test(part) ? own : own.filter(source => !assisted.test(source));
    if (ownership.test(part) && !support.length) return true;
    if (addsUnsupportedJobTool(part, support) || !supportsJdItem(part, "answer", support.join("\n"))) return true;
    if (passed.test(part) && !support.some(source => passed.test(source)
        && (!allCases.test(part) || allCases.test(source)))) return true;
    if (unsupportedAction(part, original, support)) return true;
    if (actions.some(action => action.test(part) && original.some(source => action.test(source))
        && !support.some(source => action.test(source)))) return true;
    if (!collective && hasUncitedWritingNumber(part, own, own)) return true;
  }
  return false;
}

// Check assertions and presuppositions, not hypothetical scenarios or requests
// for missing facts. A team accomplishment alone cannot license "you designed".
const personalAction = /(?:候选人|[你您]|本人|我)(?:曾经|已经|亲自|独立|实际(?:上)?|具体|主要|直接|是?如何|是?怎样)?(?:主导|负责|承担|牵头|实现|开发|设计|部署|上线)/u;
const premise = /既然|[你您](?:刚才|之前)?(?:提到|说过|表示)|\b(?:you|the candidate|i) (?:said|mentioned|led|owned|implemented|built|designed|deployed)\b/iu;
// "你实际负责的部分" leaves the work open. A named component after
// "负责的" instead assumes the candidate owned it.
const openRole = /(?:负责|承担)(?:了|过)?(?:[^的]*吗$|(?:的(?:具体|实际)?(?:工作(?:内容)?|部分|内容|范围|职责|模块|环节)?)?(?:(?:是|包括|有)?(?:哪|什么)|(?:开始|讲起|说起)?$))|\bwhat (?:did you own|were you responsible for)\b/iu;

type PremiseSource = string | { excerpt: string; context: string };

// Verify the cited page and its enclosing sentence together. Paging cannot
// remove an earlier subject or negation, nor borrow support from another page.
export function interviewPageSource(page: CareerTaskEvidence, frozen: CareerTaskEvidence): PremiseSource[] {
  const text = frozen.excerpt;
  const start = page.startOffset ?? text.indexOf(page.excerpt);
  const end = start + page.excerpt.length;
  if (start < 0 || text.slice(start, end) !== page.excerpt) return [];
  if (text === page.excerpt) return [text];
  const boundary = /[。！？!?；;\n]|\.(?=\s|$)/u;
  const before = text.slice(0,start).split(boundary).at(-1) ?? "";
  const after = text.slice(end).split(boundary)[0] ?? "";
  return [{ excerpt:page.excerpt, context:before + page.excerpt + after }];
}

export function unsupportedInterviewPremise(content: string, sources: PremiseSource[]) {
  return clauses(content).some(part => {
    if (conditional.test(part) || caveat.test(part)) return false;
    const action = personalAction.exec(part);
    if (!premise.test(part)) {
      if (!action) return false;
      if (!/为什么|为何|如何|怎样/u.test(part)) {
        const suffix = part.slice(action.index + action[0].length);
        if (openRole.test(part) || (/^[你您]/u.test(action[0]) && /^过(?!的).*吗$/u.test(suffix))) return false;
      }
    }
    const required = actions.filter(action => action.test(part));
    if (!required.length && !/主导|独立|生产|上线|\d|\b(?:led|production)\b/iu.test(part)) return false;
    const supports = (source: string) => {
      const support = clauses(source).filter(clause => !caveat.test(clause) && hasOtherOwner(clause) === hasOtherOwner(part));
      return required.every(action => support.some(clause => action.test(clause)))
        && !unsupportedInterviewRewrite(part, source, [source]);
    };
    return !sources.some(source => typeof source === "string"
      ? supports(source) : supports(source.context) && supports(source.excerpt));
  });
}
