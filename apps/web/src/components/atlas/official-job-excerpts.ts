/** Display bounded, contiguous quotes. A mention is not a requirement or a salary estimate. */
const years = /(?:\b\d{1,2}(?:\s*(?:[-–~]|to)\s*\d{1,2})?\s*\+?\s*(?:years?|yrs?)\b.{0,80}\b(?:experience|industry|engineering|development|building|working|programming|coding)\b|(?<!\d)(?:\d{1,2}|[一二三四五六七八九十])\s*(?:[-–~至]\s*(?:\d{1,2}|[一二三四五六七八九十]))?\s*\+?\s*年.{0,28}(?:经验|开发|从事|研发))/iu;
const language = /(?:\bEnglish\b|英语|英文)/iu;
const communication = /(?:\b(?:read(?:ing)?|writ(?:e|ing|ten)|speak(?:ing)?|spoken|oral|verbal|fluenc\w*|fluent\w*|proficien\w*|communicat\w*|conversational|working language|language skills?)\b|读写|听说|口语|流利|熟练|交流|沟通|工作语言|会议|四级|六级|文档|面试)/iu;
const money = /(?:[¥￥$€£]\s*\d|\b(?:USD|RMB|CNY|EUR|GBP)\s*\d|\d\s*(?:万元?|[kK](?![a-zA-Z])|千|元|USD|RMB|CNY|EUR|GBP))/u;
const pay = /(?:\b(?:salar(?:y|ies)|compensation|pay|remuneration|annual base|OTE|base wage)\b|薪(?:资|酬|水)|月薪|年薪|底薪|基本工资|总包|月工资|[kK万千]\s*[·×*]\s*\d{1,2}\s*薪)/iu;

function excerpt(line: string, at: number) {
  const start = Math.max(0, at - 80), end = Math.min(line.length, start + 245);
  return (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "");
}

const excludedSection = /^(?:preferred\b|preferences?\b|optional\b|desirable\b|nice[- ]to[- ]haves?\b|bonus\b|about us\b|about the company\b|who we are\b|加分项|优先条件|优选条件|公司(?:介绍|简介)|关于我们)/iu;
const requiredSection = /^(?:(?:minimum|basic|required|mandatory) (?:qualifications?|requirements?|skills?)\b|required\s*(?=:|$)|requirements?\b|must[- ]haves?\b|what you(?:'ll)? need\b|任职(?:资格|要求)|(?:基本|最低|职位|岗位|硬性)要求|必备条件)/iu;
const nonRequirement = /\b(?:preferred|preferably|optional|desirable|a plus|bonus|nice[- ]to[- ]have|up to|typically|ideal(?:ly)?|history|since|founded|our (?:team|company)|we have)\b|(?:我们|公司|团队)(?:拥有|具备|有)|优先|加分|不限|可选|非必[须需]|最好|成立|等同经验/iu;
const negatedMinimum = /\b(?:no (?:need for|minimum)|(?:not|(?:do|does|is)n['’]t)\s+(?:require[ds]?|mandatory|essential|necessary))\b|无[须需]|不(?:要求|必|需要?)/iu;
const duration = /(?<![\d.零〇一二两三四五六七八九十百千])(\d{1,2}|[一二两三四五六七八九十]{1,3})(?:\s*(?:[-–~至]|to)\s*(\d{1,2}|[一二两三四五六七八九十]{1,3}))?\s*(\+)?\s*(years?\b|yrs?\b|年(?:及?以上)?)/giu;
const minimumPrefix = /\b(?:minimum(?: of)?|at least|requires?|must have)\s*$/iu;
const candidatePrefix = /(?:\b(?:you have|experience|required|qualifications?|requirements?)|要求|必备条件|具备|须有|至少|应有|经验|学历,)\s*:?$/iu;

function yearCount(value: string) {
  if (/^\d/u.test(value)) return Number(value);
  if (value === "两") return 2;
  const digits = "零一二三四五六七八九";
  if (value.length === 1 && value !== "十") return digits.indexOf(value);
  const tens = /^([一二三四五六七八九])?十([一二三四五六七八九])?$/u.exec(value);
  return tens ? digits.indexOf(tens[1] ?? "一") * 10 + digits.indexOf(tens[2] ?? "零") : undefined;
}

/** Only compare a single stated minimum. Quotes remain independent of ranking. */
export function listedExperienceThreshold(description: string): number | undefined {
  let excluded = false;
  let minimum: number | undefined;
  for (const raw of description.normalize("NFKC").split(/[\r\n]+|(?<=[。!?;])|(?<=\.)\s+(?=[A-Z\d])/u)) {
    const part = raw.replace(/^[\s#*•【[-]+/u, "");
    if (excludedSection.test(part)) excluded = true;
    else if (requiredSection.test(part)) excluded = false;
    if (excluded) continue;
    if (/^(?:or\b|或)|\bno (?:prior )?experience (?:is )?required\b|经验不限|无工作年限要求/iu.test(part)) return undefined;
    if (nonRequirement.test(part) || negatedMinimum.test(part) || !/\bexperience\b|经验/iu.test(part)) continue;

    const [match, second] = part.matchAll(duration);
    if (!match) continue;
    if (second || /\bor (?:equivalent|(?:a |an )?(?:master|bachelor|phd|degree|training))|或(?:者)?(?:同等|等效|本科|硕士|博士)/iu.test(part)) return undefined;
    const [, lower, upper, plus, unit] = match;
    const before = part.slice(0, match.index).trim();
    const after = part.slice(match.index + match[0].length);
    const experience = unit!.startsWith("年") ? /^[^。!?]{0,28}经验/u : /^[^.!?]{0,76}\bexperience\b/iu;
    if (!experience.test(after)) continue;
    // A bare range or "5+" in a qualifications list is explicit. Within prose
    // require a candidate-facing cue so employer or team history cannot set a floor.
    const explicitMinimum = minimumPrefix.test(before);
    if (!explicitMinimum && !upper && !plus && !unit!.endsWith("以上")) continue;
    if (before && !explicitMinimum && !candidatePrefix.test(before)) continue;
    if (minimum !== undefined) return undefined;
    minimum = yearCount(lower!);
    if (!minimum || (upper && (yearCount(upper) ?? 0) < minimum)) return undefined;
  }
  return minimum;
}

export function officialJobExcerpts(description: string) {
  const quotes: { experience?: string; language?: string; pay?: string } = {};
  for (const raw of description.split(/[\r\n]+|(?<=[。！？])/u)) {
    const line = raw.trim();
    if (!line) continue;
    if (!quotes.experience) {
      const at = line.search(years);
      if (at >= 0) quotes.experience = excerpt(line, at);
    }
    if (!quotes.language) {
      const at = line.search(language);
      if (at >= 0 && communication.test(line.slice(Math.max(0, at - 80), at + 150))) quotes.language = excerpt(line, at);
    }
    if (!quotes.pay) {
      const at = line.search(money);
      if (at >= 0 && pay.test(line.slice(Math.max(0, at - 65), at + 65))) quotes.pay = excerpt(line, at);
    }
    if (quotes.experience && quotes.language && quotes.pay) break;
  }
  return quotes;
}
