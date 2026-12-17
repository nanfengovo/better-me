import { candidateDutyClauses, includesSearchText, normalizeSearchText } from "@better-me/opportunities";
import { resolvePlatformSearchRegion } from "./platform-search.js";
import { resolveSourceCountryCode, sourcePlaces } from "./source-country.js";
import type { DiscoverOfficialJobsInput, OfficialJobDiscoveryCandidate } from "./official-job-discovery-contracts.js";

/** Work down the ranked groups one position at a time, preserving each employer's own ordering. */
export function interleaveEmployers<T>(ranked: readonly T[], employer: (item: T) => string): T[] {
  const groups = new Map<string, T[]>();
  for (const item of ranked) {
    const key = employer(item).normalize("NFKC").trim().toLowerCase();
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const ordered: T[] = [];
  for (let index = 0; ordered.length < ranked.length; index++) {
    for (const group of groups.values()) if (index < group.length) ordered.push(group[index]!);
  }
  return ordered;
}

export async function mapDiscoveryItems<T, R>(items: readonly T[], concurrency: number, read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await read(items[index]!);
    }
  }));
  return results;
}

export function discoveryRegion(region?: string) {
  const explicitCountry = region ? resolveSourceCountryCode(region) : undefined;
  const city = region && !explicitCountry ? resolvePlatformSearchRegion(region) : undefined;
  const country = explicitCountry ?? city?.countryCode;
  const english = city?.platforms.linkedin ?? (country ? new Intl.DisplayNames(["en"], { type: "region" }).of(country) : undefined) ?? region;
  const matches = (location: { city?: string | null; country?: string | null; region?: string | null }) => {
    if (!region) return true;
    if (country && location.country?.toUpperCase() !== country) return false;
    if (city) return [city.name, ...city.aliases].some(name => location.city && includesSearchText(location.city, name));
    return Boolean(country || [location.city, location.region, location.country].some(part => part && includesSearchText(part, region)));
  };
  return { city, country, english, matches };
}

/** Related spellings can widen retrieval; confirmed skill labels still require the job text and the user's own skills. */
export function officialQuerySkills(input: DiscoverOfficialJobsInput) {
  const terms = input.skills.slice(0, 2);
  if (terms.some(skill => /^(?:c#|csharp|\.net|dotnet|asp\.net(?: core)?)$/i.test(skill))) {
    for (const alternate of [".NET", "C#"]) if (!terms.some(skill => skill.toLowerCase() === alternate.toLowerCase())) terms.push(alternate);
  }
  return terms;
}

export function includesOfficialSkill(text: string, skill: string): boolean {
  if (/^(?:ai[ -]?)?agents?$/i.test(skill.trim()) && /\bAI[ -]agents?\b/i.test(text)) return true;
  // "react quickly to changing priorities" is not evidence of a UI framework.
  // Strip just the verb, so a separate framework mention still counts.
  const content = /^react$/i.test(skill.trim())
    ? text.replace(/\breact\s+(?:(?:quickly|rapidly|promptly|appropriately|swiftly|calmly|positively|effectively|proactively|flexibly|immediately|accordingly)\b|to\s+(?:change[s]?|feedback|new|market|shifts?|changing|urgent|unexpected|emergenc\w*|issues?|events?|threats?)\b|in (?:time|response)\b)/giu, " ")
    : text;
  return includesSearchText(content, skill);
}

export function matchedOfficialSkills(text: string, input: DiscoverOfficialJobsInput): string[] {
  return [...new Set([...input.skills, ...(input.secondarySkills ?? [])])].filter(skill => includesOfficialSkill(text, skill));
}

export function relatedOfficialSkills(text: string, input: DiscoverOfficialJobsInput): string[] {
  const own = [...input.skills, ...(input.secondarySkills ?? [])].map(term => term.toLowerCase());
  const related = officialQuerySkills(input).filter(term => !own.includes(term.toLowerCase()) && includesSearchText(text, term));
  // These are cues in the posting, never new public search terms or required-skill evidence.
  if (seeksAiEngineering(input.role) && input.skills.some(skill => /^(?:(?:ai[ -]?)?agents?|agentic|智能体)$/i.test(skill.trim()))) {
    for (const term of ["agentic", "智能体", "AI Agent"]) {
      if (term === "AI Agent" && own.some(skill => /^(?:ai[ -]?)?agents?$/.test(skill))) continue;
      if (!own.includes(term.toLowerCase()) && includesOfficialSkill(text, term)) related.push(term);
    }
  }
  return related;
}

const software = /software|developer|programmer|backend|front.?end|full.?stack|\.net|c#|软件|后端|全栈|前端|程序员|上位机/i;
const aiTopic = /\b(?:gen(?:erative[ -]?)?ai|ai|llms?|agentic|large language models?|ai[ -]?agents?)\b|智能体|大模型|人工智能/iu;
const engineeringTitle = /\b(?:engineer(?:ing)?|developer|programmer)s?\b|(?:工程师|开发|研发)/iu;
const aiFeature = /\b(?:build(?:ing)?|develop(?:ing)?|implement(?:ing)?|design(?:ing)?|integrat(?:e|ing)|deploy(?:ing)?|maintain(?:ing)?|operat(?:e|ing)|evaluat(?:e|ing)|ship(?:ping)?)\b[^.;!?\n]{0,65}\b(?:AI(?:[ -]powered)?[ -](?:assistants?|applications?|agents?|workflows?|features?|products?|systems?)|agentic|LLM[s]?|RAG|large language models?)\b|(?:构建|实现|集成|开发|设计|部署|维护|评测).{0,28}(?:智能体|大模型|AI\s*(?:应用|功能|助手|Agent)|LLM|RAG)|(?:智能体|大模型应用|AI\s*(?:应用|Agent|助手)).{0,12}(?:开发|研发|集成|部署|评测)/iu;
const toolUsage = /\b(?:use|using|with the help of|assisted by|using tools (?:like|such as))\s+(?:an? )?(?:AI|LLMs?|ChatGPT|Copilot|Codex)\b|\bwith (?:an? |the )?(?:AI (?:assistants?|agents?)|Copilot|ChatGPT|Codex)\b|(?:使用|借助|利用)\s*(?:AI\s*(?:智能体|助手|大模型|Agents?)?|ChatGPT|Codex|Copilot|智能体|大模型)/iu;

function seeksAiEngineering(role: string) {
  if (!role) return false;
  return !otherRole.test(role) && (aiTopic.test(role) && engineeringTitle.test(role) || /^ai[ -]?agents?$/i.test(role.trim()));
}

/** An analyst using an assistant and an engineer developing it have distinct responsibilities. */
export function matchesAiEngineeringRole(job: Pick<OfficialJobDiscoveryCandidate, "title" | "description">, role: string): boolean {
  if (!seeksAiEngineering(role)) return true;
  if (otherRole.test(job.title) || !engineeringTitle.test(job.title)) return false;
  if (aiTopic.test(job.title) || developmentTitle.test(job.title) && /\bagents?\b/i.test(job.title)) return true;
  return candidateDutyClauses(job.description ?? "").some(line =>
    !negatedRequirement.test(line) && !/\b(?:no need to|not responsible|not expected|will not|do not)\b|不(?:会|再)?负责|不涉及/iu.test(line)
    // "Build AI agents using AI models" keeps its object. "Build forms using AI agents" loses it.
    && line.split(toolUsage).some(clause => aiFeature.test(clause)));
}

export function discoveryRoleScore(title: string, input: DiscoverOfficialJobsInput): number {
  if (input.role && includesSearchText(title, input.role)) return 8;
  if (seeksAiEngineering(input.role)) return engineeringTitle.test(title) && !otherRole.test(title) ? aiTopic.test(title) ? 6 : 2 : 0;
  if (software.test(input.role) && software.test(title)) return 6;
  if (software.test(input.role) && /engineer|工程师|开发|automation/i.test(title)) return 2;
  return 0;
}

type SkillScope = Pick<OfficialJobDiscoveryCandidate, "title" | "description" | "location" | "locations" | "matchedSkills" | "relatedSkills">;
const developmentTitle = /\b(?:software|applications?|full[ -]?stack|back[ -]?end|front[ -]?end|web|(?:ai[ -]?)?agents?|agentic ai)\s+(?:development\s+)?(?:engineer(?:ing)?|developer|programmer)s?\b|(?:全栈|前端|后端|软件|应用|智能体|\b(?:ai[ -]?)?agents?)\s*(?:开发|研发|工程师)/i;
const otherRole = /\b(?:hardware|firmware|embedded|qa|sdet|test(?:ing|er)?|quality|sales|support|manager|recruiter|customer service|call center)\b|硬件|硬体|嵌入式|测试|质量|销售|支持|实施|运维|招聘|经理|客服/i;
const codingSkill = /^(?:csharp|cpp|dotnet|java|javascript|typescript|python|golang|go|rust|kotlin|swift|php|ruby|scala|react|vue|angular|node|nextjs|spring(?:boot)?|fastapi|django|flask|electron|wpf|langchain|langgraph)$/;
const supportingSkill = /^(?:sql|postgresql|mysql|sqlite|redis|mongodb|elasticsearch|kafka|rabbitmq|efcore|docker|kubernetes|rag|llm|agent|aiagent|智能体)$/;

function skillKey(skill: string): string {
  return normalizeSearchText(skill).replace(/\s/g, "").replace(/^(react|node|vue)(?:javascript|js)?\d*$/, "$1")
    .replace(/^nextjavascript$/, "nextjs").replace(/^postgres$/, "postgresql")
    .replace(/^(?:asp)?dotnet(?:core|framework)?$/, "dotnet").replace(/^(?:ms)?sqlserver$/, "sql");
}

export const negatedRequirement = /\b(?:not (?:strictly )?(?:required|needed|mandatory|necessary|essential|a requirement)|(?:do|does) not require|no [^;!?。；]{0,100}\b(?:required|necessary|needed))\b|无需|无须|不要求|不需要|非必需|非必须|非硬性要求|不是必需/i;

/** Keep "C#, Python and SQL are not required" together, but separate independent qualifications. */
export function requirementClauses(line: string): string[] {
  if (!negatedRequirement.test(line)) return [line];
  return line.split(/(?:[,，]|\band\b|以及|并且)\s*(?=no\b|(?:do|does) not\b|无需|无须|不要求|不需要)|(?<=required|mandatory|experience|necessary|needed|essential|要求|经验|必须)\s*(?:[,，]|\band\b)|\b(?:but|however|whereas)\b|但(?:是)?/i);
}

function hasTechnicalPair(skills: string[]): boolean {
  const technical = new Set(skills.map(skillKey).filter(key => codingSkill.test(key) || supportingSkill.test(key)));
  return technical.size >= 2 && [...technical].some(key => codingSkill.test(key));
}

const frontend = /front[ -]?end|前端/i;
const backend = /back[ -]?end|后端/i;

/** A compact listing may merit a detail read, never a confirmed match on its own. */
export function transferableDevelopmentTitle(title: string, input: DiscoverOfficialJobsInput): boolean {
  if (!input.skills.length || !input.secondarySkills || input.secondarySkills.length < 2 || otherRole.test(title)) return false;
  if (!developmentTitle.test(title) && !(seeksAiEngineering(input.role) && aiTopic.test(title) && engineeringTitle.test(title))) return false;
  if (!input.role) return input.skills.some(skill => codingSkill.test(skillKey(skill))) && hasTechnicalPair(input.secondarySkills);
  if (otherRole.test(input.role) || !(software.test(input.role) || developmentTitle.test(input.role) || seeksAiEngineering(input.role))) return false;
  if (frontend.test(input.role) && !backend.test(input.role) && backend.test(title) && !frontend.test(title)) return false;
  if (backend.test(input.role) && !frontend.test(input.role) && frontend.test(title) && !backend.test(title)) return false;
  return hasTechnicalPair(input.secondarySkills);
}

/** Only broaden an existing development search. Secondary evidence never becomes primary evidence. */
export function matchesTransferableDevelopment(job: SkillScope, input: DiscoverOfficialJobsInput): boolean {
  if (!job.description || !transferableDevelopmentTitle(job.title, input)) return false;
  const skills = job.matchedSkills.filter(skill => input.secondarySkills?.includes(skill));
  if (skills.length < 2) return false;
  if (input.region) {
    const region = discoveryRegion(input.region);
    const places = job.locations?.length ? job.locations : sourcePlaces(job.location ?? "");
    if (!places.some(place => region.matches({ city: place.city ?? place.raw, region: place.region, country: place.countryCode }))) return false;
  }
  const description = job.description.split(/\n+|(?<=[。！？;；])|(?<=\.)\s+(?=[A-Z])/u)
    .flatMap(requirementClauses).filter(line => !negatedRequirement.test(line)).join("\n");
  return hasTechnicalPair(skills.filter(skill => includesOfficialSkill(description, skill)));
}

export function matchesOfficialSkillScope(job: SkillScope, input: DiscoverOfficialJobsInput): boolean {
  if (!matchesAiEngineeringRole(job, input.role)) return false;
  return job.matchedSkills.some(skill => input.skills.includes(skill)) || Boolean(job.relatedSkills?.length)
    || matchesTransferableDevelopment(job, input);
}
