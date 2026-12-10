import type { ProjectedResume } from "@better-me/core";
import { supportsPhoneSearchStack, type PhoneSearchStack } from "@better-me/agent-contracts";
import type { PhoneCollectedJob } from "../services/phone-use-client";

interface ResumeStackOption {
  preference: PhoneSearchStack;
  source: string;
  evidence?: { experienceId: string; project: string; claimIds: string[] };
  strength: number;
}

export interface PhoneResumeStack {
  resumeId: string;
  name: string;
  options: ResumeStackOption[];
}

const backendLabels: [PhoneSearchStack["backend"], RegExp][] = [
  ["ASP.NET Core", /asp\s*\.\s*net\s*core/iu],
  [".NET Core", /(?:\.\s*net|\bdotnet)\s*core\b/iu],
  [".NET", /\.net\b|\bc\s*#|\bdotnet\b/iu],
  ["Java", /\bjava\b|\bspring\s*boot\b/iu],
  ["Node.js", /\b(?:nest\.?js|express\.?js)\b|\bnode\.?js\b\s*(?:(?:开发|构建|实现|维护|搭建|提供)\s*)?(?:服务端|后端|服务|接口|backend|server|api)|(?:服务端|后端|backend|server|api)\s*(?:(?:使用|采用|基于|using|in|with)\s*)?node\.?js\b/iu],
];
const frontendLabels: [PhoneSearchStack["frontend"], RegExp][] = [
  ["Vue 3", /\bvue(?:\.js)?\s*3\b/iu],
  ["Vue", /\bvue(?:\.js)?(?:\s*[23])?\b/iu],
  ["React", /\breact(?:\.js|js)?\b(?!\s*native)/iu],
  ["Angular", /\bangular\b/iu],
];
const indirect = /配合|协[助作]|对接|联调|了解|熟悉|未(?:使用|参与|负责)|不(?:涉及|负责)|collaborat|familiar|exposure|\b(?:did not|not responsible|never (?:used|worked)|worked with (?:the )?(?:front|back))/iu;
const implementation = /开发|实现|构建|搭建|维护|负责|交付|编写|develop|implement|built|maintain|designed/iu;

/** Use co-occurring evidence within one visible experience; never combine two projects into a stack. */
export function derivePhoneResumeStack(resume: Pick<ProjectedResume, "experiences">, resumeId: string, name: string): PhoneResumeStack | undefined {
  const options = new Map<string, ResumeStackOption>();
  for (const experience of resume.experiences) {
    if (experience.type === "education") continue;
    const clauses = experience.claims.flatMap(claim => claim.text.split(/[。；;\n，,]/u))
      .map(text => text.trim()).filter(Boolean);
    const fragments = clauses.filter(text => implementation.test(text) && !indirect.test(text));
    const stack = experience.techStack.join("、");
    const text = [...fragments, stack].join("\n").normalize("NFKC");
    const backends = backendLabels.filter(([, pattern]) => pattern.test(text));
    const frontends = frontendLabels.filter(([, pattern]) => pattern.test(text));
    // An experience naming several different frameworks is ambiguous. Do not invent a pairing.
    const strongestNet = backends.find(([label]) => label.includes(".NET"))?.[0];
    const back = backends.filter(([label]) => !label.includes(".NET") || label === strongestNet);
    const front = frontends.filter(([label]) => label !== "Vue" || !frontends.some(([v]) => v === "Vue 3"));
    if (back.length !== 1 || front.length !== 1) continue;
    const [backend, backendPattern] = back[0]!;
    const [frontend, frontendPattern] = front[0]!;
    const namesBackend = (line: string) => backendPattern.test(line.normalize("NFKC"));
    const namesFrontend = (line: string) => frontendPattern.test(line.normalize("NFKC"));
    const backendWork = fragments.some(namesBackend);
    const frontendWork = fragments.some(namesFrontend);
    // A tool listed on a project does not override “只与前端联调” or “未使用 React”.
    if (clauses.some(line => indirect.test(line) &&
      ((!frontendWork && namesFrontend(line)) || (!backendWork && namesBackend(line))))) continue;
    const quotes = fragments.filter(line => namesBackend(line) || namesFrontend(line));
    const strength = Number(backendWork) + Number(frontendWork);
    const key = `${backend} / ${frontend}`;
    const source = [...quotes, ...(strength < 2 && stack ? [stack] : [])].join(" · ");
    const old = options.get(key);
    if (!old || strength > old.strength) {
      const claimIds = experience.claims.filter(claim => quotes.some(line => claim.text.includes(line))).map(claim => claim.id);
      options.set(key, { preference: { backend, frontend }, source, strength,
        evidence: { experienceId: experience.id, project: experience.projectName || experience.title, claimIds } });
    }
  }
  if (!options.size) return undefined;
  return { resumeId, name, options: [...options.values()].sort((a, b) => b.strength - a.strength) };
}

export function compatiblePhoneStack(resume: PhoneResumeStack | undefined, keyword: string): PhoneSearchStack | undefined {
  const compatible = resume?.options.filter(option => supportsPhoneSearchStack(keyword, option.preference));
  const best = compatible?.[0];
  return best && best.strength !== compatible?.[1]?.strength ? best.preference : undefined;
}

export function rankPhoneJobsForResume<T extends Pick<PhoneCollectedJob, "title" | "tags" | "jdText" | "cardText">>(jobs: T[], stack?: PhoneSearchStack): T[] {
  if (!stack) return jobs;
  const backend = backendLabels.find(([label]) => label === stack.backend)![1];
  const frontend = frontendLabels.find(([label]) => label === stack.frontend)![1];
  const score = (job: T) => {
    const text = [job.title, ...job.tags, job.jdText ?? job.cardText].join("\n").normalize("NFKC");
    return Number(backend.test(text)) + Number(frontend.test(text));
  };
  return jobs.map(job => ({ job, score: score(job) })).sort((a, b) => b.score - a.score).map(row => row.job);
}
