import type { OfficialJobDiscoveryCandidate } from "./official-job-discovery-contracts.js";

const TRAVEL = /\btravel(?:ling|ing)?\b|\bbusiness trips?\b|出差|驻场|客户现场/i;
const TRAVEL_FIELD = /\b(?:(?:business|expected|required)\s+)?travel(?:\s+(?:required|requirements?|frequency|percentage))?\s*[:：]|出差(?:要求|频率|比例|安排)?\s*[:：]/i;
const NO_VALUE = /^(?:none|no|n\/?a|not required|not applicable|无|无需|不需要|不适用)\s*[.。]?$/i;
const NO_TRAVEL = /\bno (?:business )?(?:travel|business trips?)(?=\s*(?:[.。]|$|(?:is\s+)?(?:required|expected|necessary)\b))|\btravel (?:is )?not (?:required|expected|necessary)\b|无需出差|不需要出差|无出差(?:要求)?|零出差/i;
const LOW_TRAVEL = /\b(?:occasional(?:ly)?|rare(?:ly)?|infrequent(?:ly)?)\s+(?:(?:business|domestic|international|overnight)\s+)*(?:travel|business trips?)\b|\b(?:travel|business trips?)\s+(?:(?:is|are)\s+)?(?:occasional(?:ly)?|rare(?:ly)?|infrequent(?:ly)?)\b|(?:偶尔|偶发|少量|低频)(?:需要|安排|国内|国际)?出差|出差(?:频率|仅|为)?\s*(?:偶尔|少量|低频)|出差[^，。;；、]{0,8}年[度均]?\s*[一两二1-2]\s*次/i;
const HIGH_TRAVEL = /\b(?:frequent(?:ly)?|regular(?:ly)?|extensive|substantial)\s+(?:(?:business|domestic|international|overnight)\s+)*(?:travel|business trips?)\b|\b(?:travel|business trips?)\s+(?:(?:is|are)\s+)?(?:frequent(?:ly)?|regular(?:ly)?|extensive|substantial)\b|(?:频繁|经常|定期|长期)(?:需要|安排|国内|国际)?出差|出差(?:较为|较)?(?:频繁|频密)|长期驻场/i;
const REQUIRED_TRAVEL = /\bmust (?:be able to )?travel|\btravel (?:is )?required\b|\brequired to travel\b|(?:必须|需要|要求)出差/i;
const CONDITIONAL = /\b(?:except|but|unless|subject to|as needed|depending on|might|could)\b|除非|但[是需]|视情况|按需|可能/i;
const PERCENT_RANGE = String.raw`(\d{1,3}(?:\.\d+)?)\s*%?\s*(?:[-–~至到]|to)\s*(\d{1,3}(?:\.\d+)?)\s*%|(\d{1,3}(?:\.\d+)?)\s*%`;
const TRAVEL_PERCENTAGES = [
  new RegExp(String.raw`(?:\btravel\b|出差)(?:\s+(?:is|of|up|to|about|around|roughly|approximately|expected|required|estimated|at|maximum)|[\s:：-]|比例|约占|时间|最多|不超过){0,12}(?:${PERCENT_RANGE})`, "gi"),
  new RegExp(String.raw`(?:${PERCENT_RANGE})\s*(?:business\s+)?(?:travel\b|出差)`, "gi"),
];
const FOREIGN = /外商独资(?:企业|公司)?|外资企业|外资公司|(?:德国|法国|美国|英国|日本|瑞士|荷兰|瑞典|丹麦|芬兰|挪威|奥地利|比利时|加拿大|澳大利亚|新加坡|欧洲|北欧|欧美)(?:独资|跨国|隐形冠军|家族|企业|公司|研发中心)|foreign[- ](?:owned|invested) (?:company|enterprise|subsidiary)|(?:French|German|American|Japanese|Swiss|British|Dutch|Swedish|Danish|Finnish|Norwegian|Austrian|Belgian|Canadian|Australian|European|Nordic) (?:multinational|company|corporation|engineering|software|industrial|hidden champion|family[- ]owned)/i;
const FRIENDLY_DEGREE = /\bor equivalent (?:practical |hands[- ]on |professional |industry |real[- ]world |work |engineering )?experience\b|\bno (?:college |university |formal )?degree (?:is )?required\b|\bdegree (?:is )?not required\b|\bregardless of (?:formal )?(?:degree|education)\b|\bskills over degrees\b|同等(?:实践|实际|工作|工程|项目)?经验|不限学历|学历不限|大专及以上|专科及以上|不唯学历|能力优先/i;
const DEGREE_MENTION = /\b(?:bachelor(?:'s|s)?|master(?:'s|s)?|bs\/ms|b\.?s\.?\b|b\.?sc\.?\b|m\.?s\.?\b|m\.?sc\.?\b|phd|ph\.d\.|university degree|college degree|undergraduate degree)\b|全日制(?:统招)?本科|统招本科|本科及以上|硕士及以上|研究生及以上|学士学位|本科学历|硕士学历|985|211|双一流/i;
const DEGREE_BENEFIT_NOISE = /\b(?:tuition (?:reimbursement|assistance)|student loan|education (?:stipend|budget|allowance))\b|学历补贴|教育津贴|学费报销/i;
const FLEXIBLE_DEGREE = /\b(?:preferred|desirable|a plus|is a bonus|nice[- ]to[- ]have|advantage(?:ous)?|ideally)\b|本科优先|学位优先|加分|优先考虑/i;
const STRICT_DEGREE = /\b(?:required|must have|minimum (?:of )?a|at least a|mandatory)\b|全日制|统招|及以上学历|985|211|双一流|硬性要求/i;

const BOUTIQUE_SCALE = /\b(?:small (?:and agile |engineering )?team|close[- ]knit team|flat (?:hierarchy|organization|structure)|autonomous (?:engineering )?team|boutique|hidden champion|mittelstand|family[- ]owned|(?:20|30|50|80|100)\s*(?:[-–]|to)\s*(?:100|150|200|300|500)\s*(?:employees|people|engineers|colleagues))\b|隐形冠军|小而美|小而精|精品(?:外企|团队|研发)|扁平(?:化|管理)|家族企业/i;
const ENTERPRISE_SCALE = /\b(?:fortune (?:100|500)|global 2000|s&p 500|(?:10,?000|20,?000|50,?000|100,?000)\+?\s*(?:employees|colleagues|people))\b|世界\s*500\s*强|财富\s*500\s*强|万人(?:以上|规模)|全球拥有超过\s*[1-9]\d*\s*万/i;
const KNOWN_MEGACORPS = /\b(?:microsoft|bosch|western digital|maersk|mærsk|agilent|sap\b|ibm\b|oracle|cisco|intel\b|amazon|google|meta\b|siemens|philips|schneider electric|honeywell)\b|微软|博世|西部数据|马士基|安捷伦|西门子|施耐德|飞利浦|霍尼韦尔/i;
function travelLevel(clause: string): OfficialJobDiscoveryCandidate["travel"] {
  const field = TRAVEL_FIELD.exec(clause);
  const value = field ? clause.slice(field.index + field[0].length).trim() : undefined;
  const percentages = TRAVEL_PERCENTAGES.flatMap(pattern => Array.from(clause.matchAll(pattern),
    match => Number(match[2] ?? match[3])));
  // A labeled field can disclose several ceilings, e.g. different regions.
  if (value !== undefined) {
    percentages.push(...Array.from(value.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g), match => Number(match[1])));
  }
  const ceiling = percentages.length ? Math.max(...percentages) : undefined;
  if (HIGH_TRAVEL.test(clause) || (value !== undefined && /^(?:frequent|regular|extensive|经常|频繁)/i.test(value))
    || (ceiling !== undefined && ceiling > 10)) return "required";

  const low = LOW_TRAVEL.test(clause) || (value !== undefined && /^(?:occasional|rare|infrequent|偶尔|少量|低频)/i.test(value))
    || (ceiling !== undefined && ceiling > 0);
  const none = NO_TRAVEL.test(clause) || (value !== undefined && NO_VALUE.test(value)) || ceiling === 0;
  if ((low && none) || ((low || none) && CONDITIONAL.test(clause))) return "mentioned";
  if (low) return "low-frequency";
  if (none) return "not-required";
  if (REQUIRED_TRAVEL.test(clause) && (value === undefined || value === "")) return "required";
  return "mentioned";
}
function snippet(text: string, pattern: RegExp): string {
  const position = text.search(pattern);
  const start = Math.max(0, position - 140);
  return text.slice(start, start + 430);
}
function detectEducationGate(lines: readonly string[], fullText: string): Pick<OfficialJobDiscoveryCandidate, "educationGate" | "educationEvidence"> {
  const friendly = lines.find(line => FRIENDLY_DEGREE.test(line) && !DEGREE_BENEFIT_NOISE.test(line));
  if (friendly) return { educationGate: "friendly", educationEvidence: snippet(friendly, FRIENDLY_DEGREE) };
  const degreeLines = lines.filter(line => DEGREE_MENTION.test(line) && !DEGREE_BENEFIT_NOISE.test(line));
  if (degreeLines.length > 0) {
    const allFlexible = degreeLines.every(line => FLEXIBLE_DEGREE.test(line) && !STRICT_DEGREE.test(line));
    if (allFlexible) return { educationGate: "flexible", educationEvidence: snippet(degreeLines[0]!, DEGREE_MENTION) };
    const strictLine = degreeLines.find(line => STRICT_DEGREE.test(line)) ?? degreeLines[0]!;
    return { educationGate: "strict", educationEvidence: snippet(strictLine, DEGREE_MENTION) };
  }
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
  // Workday may render the value immediately below its field label.
  const fields = text.replace(/(\btravel(?: required| requirements| frequency| percentage)?|出差(?:要求|频率|比例|安排)?)\s*[:：][^\S\r\n]*\r?\n+\s*(?=occasional|rare|infrequent|frequent|regular|none\b|no\b|n\/a\b|not required|\d|偶尔|无需|无|经常)/gi, "$1: ");
  const lines = fields.split(/(?<=[。！!?;；])|(?<=\.)\s+(?=[A-Z])|\n+/u).map(line => line.trim()).filter(Boolean);
  const travel = lines.flatMap(line => line.split(/[,，、](?!\s*(?:except\b|unless\b|but\b|除非|但是|但需|视情况|按需))|\b(?:and|with)\s+(?=(?:occasional|rare|regular|frequent)\b)/i))
    .map(clause => clause.trim()).filter(clause => TRAVEL.test(clause)).map(clause => ({ clause, level: travelLevel(clause) }));
  const levels = new Set(travel.map(item => item.level));
  const level = levels.has("required") ? "required"
    : levels.has("mentioned") || (levels.has("low-frequency") && levels.has("not-required")) ? "mentioned"
    : levels.has("low-frequency") ? "low-frequency" : levels.has("not-required") ? "not-required" : "unknown";
  const travelEvidence = travel.sort((a, b) => Number(b.level === level) - Number(a.level === level))
    .slice(0, 2).map(item => snippet(item.clause, TRAVEL)).join(" / ");
  const name = company.trim().toLowerCase();
  const nature = lines.find(line => {
    const mention = line.search(FOREIGN);
    if (mention < 0) return false;
    const before = line.slice(0, mention).slice(-150).toLowerCase();
    const after = line.slice(mention).replace(FOREIGN, "").slice(0, 32);
    if (/^\s*(?:的)?(?:客户|供应商|合作伙伴|clients?|customers?|partners?|suppliers?)/i.test(after)) return false;
    if (/客户|供应商|合作方|client|customer|partner|supplier|vendor|(?:并非|不是|not)\s*(?:an?\s*)?$/i.test(before)) return false;
    return /(?:本公司|本企业|我们|我司|we (?:are|are part of)|our company is|the company is)[^。.!?;；]{0,35}$/i.test(before)
      || Boolean(name && before.includes(name) && /(?:是|为|属于|为一家|\bis\b|\ban?\b|[,，:：])[^。.!?;；]{0,45}$/i.test(before));
  });
  const education = detectEducationGate(lines, text);
  const scale = detectCompanyScale(lines, company);
  return { travel: level, ...(travelEvidence ? { travelEvidence } : {}), ...education, ...scale, employerNature: nature ? "foreign-disclosed" : "unknown",
    ...(nature ? { employerNatureEvidence: snippet(nature, FOREIGN) } : {}) };
}
