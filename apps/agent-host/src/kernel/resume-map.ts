import {
  resumeSections, type FreeChatTask, type TokenCounter,
} from "@better-me/agent-contracts";
import { CareerTaskError, digest, evidence } from "../tasks/evidence.js";
import { rankEvidence } from "./evidence-retrieval.js";

type Section = ReturnType<typeof resumeSections>[number];
export type ResumeScope = { fingerprint: string; requested: string[] };

function authorized(task: FreeChatTask) {
  const snapshot = task.conversation.context?.resumeEditContext;
  if (!snapshot) throw new CareerTaskError("resume_not_shared", 422);
  return snapshot;
}

/** Never expose the edit target or raw statement when building the planner's directory. */
export function resumeDirectory(task: FreeChatTask, budget: number, count?: TokenCounter) {
  const snapshot = authorized(task);
  const request = task.conversation.messages.at(-1)!.content;
  const entries = snapshot.experiences.flatMap((e, index) => {
    if (!e.claims.length) return [];
    const key = "E" + (index + 1);
    const label = [e.organization, e.projectName, e.title, e.start, e.end].filter(Boolean).join(" · ");
    return [evidence("resume", key, key, label.trim() || key)];
  });
  const ranked = rankEvidence(entries, request, 40).selected;
  const included = new Set<string>();
  const result: Array<[string, string, number]> = [];
  for (const item of [...ranked.map(hit => hit.evidence), ...entries]) {
    const id = item.sourceId;
    if (included.has(id)) continue;
    const label = Array.from(item.excerpt).slice(0, 80).join("");
    const row: [string, string, number] = [id, label, snapshot.experiences[Number(id.slice(1)) - 1]!.claims.length];
    const json = JSON.stringify(row);
    const cost = (count ? count(json) : Math.ceil(Buffer.byteLength(json) / 2)) + 2;
    if (cost > budget) continue;
    result.push(row);
    included.add(id);
    budget -= cost;
  }
  result.sort((a, b) => Number(a[0].slice(1)) - Number(b[0].slice(1)));
  return { entries: result, sections: snapshot.experiences.length };
}

/** Resolve short-lived references against one authorized version only. */
export function bindResumeScope(task: FreeChatTask, refs: string[]): ResumeScope {
  const snapshot = authorized(task);
  const prompt = task.conversation.messages.at(-1)?.content.normalize("NFKC") ?? "";
  const explicit = Array.from(prompt.matchAll(/\bE[1-9]\d*(?:\.[1-9]\d*)?\b/gi), m => m[0].toUpperCase());
  const named = snapshot.experiences.flatMap((e, i) => {
    const labels = [e.organization, e.projectName].filter((v): v is string => Boolean(v && v.trim().length >= 2));
    return labels.some(label => prompt.toLowerCase().includes(label.normalize("NFKC").toLowerCase())) ? ["E" + (i + 1)] : [];
  });
  // An explicit grant-scoped locator overrides a guessed ID. Ambiguous names
  // never select one of several employers or projects arbitrarily.
  const pointed = /只看|仅看|只分析|仅分析|只针对|只讨论|聚焦|专门|\b(?:only|focus on|specifically)\b/i.test(prompt);
  const direct = pointed && named.length === 1 ? named : refs;
  const requested = [...new Set(explicit.length ? explicit : direct)];
  const scope = { fingerprint: digest(snapshot), requested };
  readResumeSections(task, scope);
  return scope;
}

export function readResumeSections(task: FreeChatTask, scope?: ResumeScope): Section[] {
  const snapshot = authorized(task);
  if (scope && scope.fingerprint !== digest(snapshot)) throw new CareerTaskError("resume_reading_changed", 422);
  const sections = resumeSections(snapshot);
  if (!scope?.requested.length) return sections;
  const requested = new Set(scope.requested);
  const available = new Set(sections.flatMap(s => s.claims.length ? [s.id, ...s.claims.map(c => c.id)] : []));
  if (scope.requested.some(ref => !available.has(ref))) throw new CareerTaskError("resume_reference_not_granted", 422);
  return sections.flatMap(s => {
    const claims = requested.has(s.id) ? s.claims : s.claims.filter(c => requested.has(c.id));
    return claims.length ? [{ ...s, claims }] : [];
  });
}

