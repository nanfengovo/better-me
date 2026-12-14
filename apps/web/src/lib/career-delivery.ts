import type { CareerTask } from "@better-me/agent-contracts";
import { duplicatesHeadline, type ProjectedResume } from "@better-me/core";
import type { CareerFieldItem } from "./career-task-ui";

function terms(text: string) {
  const tokens = text.normalize("NFKC").toLowerCase().match(/[a-z][\w+#.~-]*|\p{Script=Han}{2,}/gu) ?? [];
  const result = new Set<string>();
  for (const token of tokens) {
    if (/\p{Script=Han}/u.test(token)) {
      for (let i = 0; i + 1 < token.length; i++) result.add(token.slice(i, i + 2));
    } else {
      const word = token.replace(/[.~-]+$/, "");
      if ((word.length >= 3 || /[+#]/.test(word)) && !/^(?:the|with|for|that|and|this|from|into|was|our|have|you|will|are|has|but|your|its|not|using|work|team|experience)$/.test(word)) result.add(word);
    }
  }
  return result;
}

/** A local recommendation only. The user must see the selection before authorizing a request. */
export function recommendCareerFields(fields: CareerFieldItem[], job: string) {
  const keywords = terms(job);
  const hits = fields.flatMap(field => {
    if (field.targetRef.kind !== "claim_text") return [];
    const matched = [...terms(field.text)].filter(word => keywords.has(word));
    return matched.length ? [{id: field.id, score: matched.length}] : [];
  });
  return hits.sort((a, b) => b.score - a.score).slice(0, 8).map(hit => hit.id);
}

/** Match only against verbatim lines of the frozen JD, never infer a requirement. */
export function matchingRequirement(jd: string, original: string) {
  const keywords = terms(original);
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
  const covered = [...terms(bullets.join(" ") + " " + (resume.skills ?? []).join(" "))].filter(token => keywords.has(token));
  return {
    covered: covered.slice(0, 12),
    repeated: [...new Set(openings.filter((word, i) => openings.indexOf(word) !== i))],
    long: bullets.filter(line => line.length > (resume.locale === "en" ? 240 : 105)).length,
    mixedVoice: openings.includes("i") && openings.some(word => word !== "i"),
    mixedTense: openings.some(word => word?.endsWith("ed")) && openings.some(word => word?.endsWith("ing")),
  };
}
