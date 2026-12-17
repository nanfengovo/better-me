import { assessTravel } from "@better-me/opportunities";
import type { OfficialJobDiscoveryCandidate } from "./official-job-discovery-contracts.js";

const FOREIGN = /外商独资(?:企业|公司)?|外资企业|外资公司|(?:德国|法国|美国|英国|日本|瑞士|荷兰|瑞典|丹麦|芬兰|挪威|奥地利|比利时|加拿大|澳大利亚|新加坡|欧洲|北欧|欧美)(?:独资|跨国|隐形冠军|家族|企业|公司|研发中心)|foreign[- ](?:owned|invested) (?:company|enterprise|subsidiary)|(?:French|German|American|Japanese|Swiss|British|Dutch|Swedish|Danish|Finnish|Norwegian|Austrian|Belgian|Canadian|Australian|European|Nordic) (?:multinational|company|corporation|engineering|software|industrial|hidden champion|family[- ]owned)/gi;
const FRIENDLY_DEGREE = /\bno (?:college |university |formal |bachelor['’]?s? )?degree (?:is )?required\b|\bdegree (?:is )?not (?:required|mandatory)\b|\bregardless of (?:formal )?(?:degree|education)\b|\bskills over degrees\b|不限学历|学历不限|大专及以上|专科及以上|不唯学历|不要求本科|本科(?:学历)?(?:非必需|非必须|非硬性要求|不是硬性要求)/i;
const HIGHER_DEGREE_WAIVER = /\b(?:no (?:(?:master['’]?s?|m\.?s\.?|ph\.?d) degree|master['’]s|ph\.?d) (?:is )?required|(?:(?:master['’]?s?|m\.?s\.?|ph\.?d) degree|master['’]s|ph\.?d) (?:is )?not (?:required|mandatory))\b|(?:无需|不要求|不需要)(?:硕士|研究生|博士)|(?:硕士|研究生|博士)(?:学历|学位)?(?:非必需|非必须|非硬性要求|不是硬性要求)/i;
const EQUIVALENT_EXPERIENCE = /\bor (?:an )?equivalent (?:(?:combination of )?education and (?:relevant )?)?(?:practical |hands[- ]on |professional |industry |real[- ]world |work |engineering )?experience\b|(?:或(?:者)?(?:具备|具有|有)?|可接受)同等(?:实践|实际|工作|工程|项目)?经验/i;
// A bare "master" or "MS" also names business data, job functions, software and time units.
const DEGREE_MENTION = /\b(?:bachelor(?:['’]?s)?|master['’]s|bs\s*\/\s*ms|ms\s*\/\s*bs|[bm]\.s|[bm]\.?sc|ph\.?d|(?:university|college|undergraduate) degree|degree(?=\s+(?:in|or equivalent)\b)|(?<!scrum[ -]|\d\s)(?:masters?|bs|ms)(?=\s+(?:in|of|degrees?|preferred|required|or equivalent)\b))\b|本科|硕士|研究生及以上|学士学位|985|211|双一流/i;
const DEGREE_BENEFIT_NOISE = /\b(?:tuition (?:reimbursement|assistance)|student loan|education (?:stipend|budget|allowance))\b|学历补贴|教育津贴|学费报销/i;
const FLEXIBLE_DEGREE = /\b(?:preferred|desirable|a plus|is a bonus|nice[- ]to[- ]have|advantage(?:ous)?|ideally)\b|本科优先|硕士优先|学位优先|加分|优先考虑/i;
const STRICT_DEGREE = /\b(?:required|must have|minimum (?:of )?a|at least a|mandatory)\b|全日制|统招|及以上学历|985|211|双一流|硬性要求/i;

const BOUTIQUE_SCALE = /\b(?:small (?:and agile |engineering )?team|close[- ]knit team|flat (?:hierarchy|organization|structure)|autonomous (?:engineering )?team|boutique|hidden champion|mittelstand|family[- ]owned|(?:20|30|50|80|100)\s*(?:[-–]|to)\s*(?:100|150|200|300|500)\s*(?:employees|people|engineers|colleagues))\b|隐形冠军|小而美|小而精|精品(?:外企|团队|研发)|扁平(?:化|管理)|家族企业/i;
const ENTERPRISE_SCALE = /\b(?:fortune (?:100|500)|global 2000|s&p 500|(?:10,?000|20,?000|50,?000|100,?000)\+?\s*(?:employees|colleagues|people))\b|世界\s*500\s*强|财富\s*500\s*强|万人(?:以上|规模)|全球拥有超过\s*[1-9]\d*\s*万/i;
const KNOWN_MEGACORPS = /\b(?:microsoft|bosch|western digital|maersk|mærsk|agilent|sap\b|ibm\b|oracle|cisco|intel\b|amazon|google|meta\b|siemens|philips|schneider electric|honeywell)\b|微软|博世|西部数据|马士基|安捷伦|西门子|施耐德|飞利浦|霍尼韦尔/i;
function snippet(text: string, pattern: RegExp | number): string {
  const position = typeof pattern === "number" ? pattern : text.search(pattern);
  const start = Math.max(0, position - 140);
  return text.slice(start, start + 430);
}

function foreignEmployerEvidence(lines: readonly string[], company: string): string | undefined {
  const name = company.trim().toLowerCase();
  for (const line of lines) {
    for (const mention of line.matchAll(FOREIGN)) {
      const before = line.slice(Math.max(0, mention.index - 150), mention.index).toLowerCase();
      const after = line.slice(mention.index + mention[0].length);
      if (/^\s*(?:['’]s\b|(?:的[^，。；]{0,10})?(?:客户|供应商|合作伙伴|合作方|代理商|服务商|提供|承接)|(?:clients?|customers?|partners?|suppliers?|vendors?)\b)/i.test(after)) continue;
      // Require a direct statement of identity or group membership, not just a nearby "we".
      const named = name ? before.lastIndexOf(name) : -1;
      const prefix = before.slice(0, named).trim();
      if (named >= 0 && /(?:客户|供应商|合作方|client|customer|partner|supplier|vendor)\s*[,，:：]?$/i.test(prefix)) continue;
      const subject = named >= 0 && /(?:^|[,，:：])$/.test(prefix)
        ? "the company" + before.slice(named + name.length) : before;
      const english = /\b(?:we(?: are|['’]re)|(?:our|the) company (?:is|belongs to)|the company[,，:：])\s*(?:part of |a subsidiary of )?(?:an? )?(?:leading |small |large |global |well-known )?$/i;
      const chinese = /(?:本公司|本企业|我们|我司|the company)\s*(?:是|为|属于|隶属于|系|[:：])\s*(?:一家|一家知名的?|一间|一个)?\s*$/i;
      if (english.test(subject) || chinese.test(subject)) return snippet(line, mention.index);
    }
  }
  return undefined;
}

function hasDegreeAlternative(clause: string, degree: number): boolean {
  const alternative = EQUIVALENT_EXPERIENCE.exec(clause);
  if (!alternative || alternative.index <= degree) return false;
  const between = clause.slice(degree, alternative.index);
  const after = clause.slice(alternative.index + alternative[0].length);
  if (/\b(?:certificat(?:e|ion)s?|licen[cs]es?|plus)\b|证书|认证|资格证|不接受/i.test(between)
    || /^\s*(?:(?:is|will|are)\s+)?(?:not|never|cannot)\b|^(?:不接受|不可|不予认可)/i.test(after)) return false;
  // Only an explicit combined alternative can replace both education and years of experience.
  return /education and/i.test(alternative[0])
    || !/\b(?:years?|yrs?|experience|skills?|proficiency|knowledge)\b|\b(?:required|mandatory)\b[\s,]*\w|年|经验|技能/i.test(between);
}

// Split only when another education condition begins. Lists of majors and joint
// education/experience alternatives can span several commas and conjunctions.
function educationConditionStarts(line: string): number[] {
  const starts: number[] = [];
  let cursor = 0;
  for (const part of line.split(/[,，]|\b(?:and|but|whereas)\b|但(?:是)?/i)) {
    const offset = line.indexOf(part, cursor);
    cursor = offset + part.length;
    if (DEGREE_MENTION.test(part) || FRIENDLY_DEGREE.test(part) || HIGHER_DEGREE_WAIVER.test(part)) starts.push(offset);
  }
  return starts;
}

function detectEducationGate(lines: readonly string[], fullText: string): Pick<OfficialJobDiscoveryCandidate, "educationGate" | "educationEvidence"> {
  let friendly: string | undefined;
  let flexible: string | undefined;
  for (const line of lines) {
    const starts = educationConditionStarts(line);
    for (const [index, offset] of starts.entries()) {
      const clause = line.slice(offset, starts[index + 1]);
      if (DEGREE_BENEFIT_NOISE.test(clause)) continue;
      if (HIGHER_DEGREE_WAIVER.test(clause)) {
        flexible ??= snippet(line, offset + clause.search(HIGHER_DEGREE_WAIVER));
        continue;
      }
      if (FRIENDLY_DEGREE.test(clause)) {
        friendly ??= snippet(line, offset + clause.search(FRIENDLY_DEGREE));
        continue;
      }
      const degree = clause.search(DEGREE_MENTION);
      if (degree < 0) continue;
      if (hasDegreeAlternative(clause, degree)) friendly ??= snippet(line, offset + clause.search(EQUIVALENT_EXPERIENCE));
      else if (FLEXIBLE_DEGREE.test(clause) && !STRICT_DEGREE.test(clause)) flexible ??= snippet(line, offset + degree);
      else return { educationGate: "strict", educationEvidence: snippet(line, offset + degree) };
    }
  }
  if (friendly) return { educationGate: "friendly", educationEvidence: friendly };
  if (flexible) return { educationGate: "flexible", educationEvidence: flexible };
  if (fullText.trim().length >= 160) return { educationGate: "not-mentioned" };
  return {};
}

function detectCompanyScale(lines: readonly string[], company: string): Pick<OfficialJobDiscoveryCandidate, "companyScale" | "companyScaleEvidence"> {
  const trimmed = company.trim();
  if (trimmed && KNOWN_MEGACORPS.test(trimmed)) {
    return { companyScale: "enterprise", companyScaleEvidence: `大型跨国集团（${trimmed.slice(0, 120)}）` };
  }
  const enterpriseLine = lines.find(line => ENTERPRISE_SCALE.test(line));
  if (enterpriseLine) return { companyScale: "enterprise", companyScaleEvidence: snippet(enterpriseLine, ENTERPRISE_SCALE) };
  const boutiqueLine = lines.find(line => BOUTIQUE_SCALE.test(line));
  if (boutiqueLine) return { companyScale: "boutique", companyScaleEvidence: snippet(boutiqueLine, BOUTIQUE_SCALE) };
  return {};
}

/** Preferences are supported by text attributable to this role or the named hiring organization. */
export function describeJobPreferences(text: string, company: string): Pick<OfficialJobDiscoveryCandidate,
  "travel" | "travelEvidence" | "educationGate" | "educationEvidence" | "companyScale" | "companyScaleEvidence" | "employerNature" | "employerNatureEvidence"> {
  const lines = text.split(/(?<=[。！!?;；])|(?<=\.)\s+(?=[A-Z\p{Script=Han}])|\n+/u).map(line => line.trim()).filter(Boolean);
  const { travel: level, quotes } = assessTravel(text);
  const travelEvidence = quotes.join(" / ");
  const nature = foreignEmployerEvidence(lines, company);
  const education = detectEducationGate(lines, text);
  const scale = detectCompanyScale(lines, company);
  return { travel: level, ...(travelEvidence ? { travelEvidence } : {}), ...education, ...scale, employerNature: nature ? "foreign-disclosed" : "unknown",
    ...(nature ? { employerNatureEvidence: nature } : {}) };
}
