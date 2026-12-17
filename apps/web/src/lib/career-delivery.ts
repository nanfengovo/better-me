import type { CareerTask } from "@better-me/agent-contracts";
import { duplicatesHeadline, type ProjectedResume } from "@better-me/core";
import type { CareerFieldItem } from "./career-task-ui";

const words = new Intl.Segmenter("zh", { granularity: "word" });
const common = new Set((
  "负责 开发 维护 参与 协助 完成 使用 熟悉 熟练 掌握 具备 具有 进行 相关 经验 工作 岗位 职位 职责 任职 要求 优先 项目 技术 能力 工程 工程师 软件 系统 团队 设计 实现 通过 支持 优化 管理 处理 问题 日常 需要 能够 独立 以上 " +
  "the with for that and this from into was our have you will are has but your its not using used use work working worked team " +
  "experience years skills requirements responsibilities responsible required preferred projects project design designed development develop developed developing " +
  "maintain maintained maintenance service services system systems software engineer build built support manage"
).split(" "));

function terms(text: string) {
  const tokens = text.normalize("NFKC").toLowerCase().match(/ci\/cd|\.net\b|[a-z][\w+#.~-]*|\p{Script=Han}{2,}/gu) ?? [];
  const result = new Set<string>();
  for (const token of tokens) {
    if (/\p{Script=Han}/u.test(token)) {
      // Avoid cross-word bigrams such as “发与” in 开发与维护. ICU also splits
      // technical words like 幂等 and 重试 into individual characters.
      let previous = "";
      for (const {segment} of words.segment(token)) {
        const single = segment.length === 1 && !/[的了与及和或并在对为有]/u.test(segment);
        const word = single ? previous + segment : segment;
        if (word.length >= 2 && !common.has(word)) result.add(word);
        previous = single ? segment : "";
      }
    } else {
      const word = token.replace(/[.~-]+$/, "");
      if ((word.length >= 3 || /[+#]/.test(word) || /^(?:go|ai|ui|ux)$/.test(word)) && !common.has(word)) result.add(word);
    }
  }
  return result;
}

// A denial or a learning plan is not evidence. Keep positive clauses in the
// same bullet for ranking without changing the text shared on confirmation.
function claimTerms(text: string) {
  const inactive = /尚未|从未|并未|没有|未曾|未(?:用|负责|使用|参与|实现|部署|接触)|不(?:会|熟悉|具备|掌握)|计划(?:学习|使用|开发)|打算|准备学习|\b(?:never|not|no experience|plan to|planning to|didn't)\b/iu;
  return terms(text.split(/[，,。；;！？!?\n]|但是|不过|\bbut\b/iu).filter(clause => !inactive.test(clause)).join(" "));
}

/** A local recommendation only. The user must see the selection before authorizing a request. */
export function recommendCareerFields(fields: CareerFieldItem[], job: string) {
  const keywords = terms(job);
  const frequency = new Map<string, number>();
  const hits = fields.flatMap(field => {
    if (field.targetRef.kind !== "claim_text") return [];
    const matched = [...claimTerms(field.text)].filter(word => keywords.has(word));
    for (const word of matched) frequency.set(word, (frequency.get(word) ?? 0) + 1);
    return matched.length ? [{id: field.id, matched}] : [];
  });
  // Cover distinctive terms first, then fill remaining slots by total overlap.
  // Repeating one topic should not use every slot ahead of another requirement.
  const selected: string[] = [];
  const covered = new Set<string>();
  while (hits.length && selected.length < 8) {
    let best = 0;
    let score = -1;
    for (const [index, hit] of hits.entries()) {
      const gain = hit.matched.reduce((sum, word) => sum + (covered.has(word) ? 0 : 1 / frequency.get(word)!), 0);
      if (gain > score || (gain === score && hit.matched.length > hits[best]!.matched.length)) {
        best = index;
        score = gain;
      }
    }
    const next = hits.splice(best, 1)[0]!;
    selected.push(next.id);
    next.matched.forEach(word => covered.add(word));
  }
  return selected;
}

/** Match only against verbatim lines of the frozen JD, never infer a requirement. */
export function matchingRequirement(jd: string, original: string) {
  const keywords = claimTerms(original);
  let best = "";
  let score = 0;
  for (const line of jd.split(/\r?\n|(?<=[。！？])\s*|(?<=\.)\s+(?=[A-Z])/u)) {
    const matches = [...terms(line)].filter(word => keywords.has(word)).length;
    if (matches > score) {
      score = matches;
      best = line.trim();
    }
  }
  return best;
}

export function previewCareerDelivery(source: ProjectedResume, task: CareerTask, approved: string[], omitted: string[]) {
  const resume = structuredClone(source);
  const selected = task.draft?.patches.filter(row => approved.includes(row.id)) ?? [];
  for (const patch of selected) {
    const ref = patch.targetRef;
    if (ref.kind === "profile_headline") resume.profile.headline = patch.proposedText;
    else if (ref.kind === "claim_text") {
      const claim = resume.experiences.find(exp => exp.id === ref.experienceId)?.claims.find(row => row.id === ref.claimId);
      if (claim) claim.text = patch.proposedText;
    }
  }
  resume.experiences = resume.experiences.filter(exp => {
    if (!exp.claims.length) return true;
    exp.claims = exp.claims.filter(claim => !omitted.includes(claim.id));
    return exp.claims.length > 0;
  });
  if (duplicatesHeadline(resume)) resume.profile.targetRoles = [];
  return resume;
}

export { missingEnglishParts, isEnglishAtsObjective } from "@better-me/core";

export function deliveryChecks(resume: ProjectedResume, jd: string) {
  const bullets = resume.experiences.flatMap(exp => exp.claims.map(item => item.text.trim()));
  const openings = bullets.map(line => line.match(/^[a-z]+/i)?.[0].toLowerCase()).filter(Boolean);
  const keywords = terms(jd);
  const covered = [...claimTerms(bullets.join("\n"))].filter(token => keywords.has(token));
  return {
    covered: covered.slice(0, 12),
    repeated: [...new Set(openings.filter((word, i) => openings.indexOf(word) !== i))],
    long: bullets.filter(line => line.length > (resume.locale === "en" ? 240 : 105)).length,
    mixedVoice: openings.includes("i") && openings.some(word => word !== "i"),
    mixedTense: openings.some(word => word?.endsWith("ed")) && openings.some(word => word?.endsWith("ing")),
  };
}
