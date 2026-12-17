import { z } from "zod";
import type { CanonicalJob } from "./schema.js";

export const WorkingConditionFilterSchema = z.enum(["weekends-off", "little-travel"]);
export type WorkingConditionFilter = z.infer<typeof WorkingConditionFilterSchema>;

export type WorkingConditionClaim = {
  kind: "weekly-rest" | "hours-per-day" | "work-mode" | "overtime" | "travel";
  value: string;
  quote: string;
  sourceUrl?: string;
  observedAt?: string;
  origin: "card-excerpt" | "job-text";
  verification: "source-stated";
};

type TravelLevel = "not-required" | "low-frequency" | "required" | "mentioned" | "unknown";

const TRAVEL = /\btravel(?:ling|ing)?\b|\bbusiness trips?\b|出差|驻场|客户现场/i;
const TRAVEL_FIELD = /\b(?:(?:business|expected|required)\s+)?travel(?:\s+(?:required|requirements?|frequency|percentage))?\s*[:：]|出差(?:要求|频率|比例|占比|安排)?\s*[:：]/i;
const NO_VALUE = /^(?:none|no|n\/?a|not required|not applicable|无|无需|不需要|不适用)\s*[.。]?$/i;
const NO_TRAVEL = /\bno (?:business )?(?:travel|business trips?)(?=\s*(?:[.。]|$|(?:is\s+)?(?:required|expected|necessary)\b))|\btravel (?:is )?not (?:required|expected|necessary)\b|\bnot required to travel\b(?!\s+(?:frequently|often))|(?:无需|无须|不需(?:要)?|不用|不要求|不|零|(?<!\d)0|无)\s*出差(?:要求)?/i;
const TRAVEL_NON_DUTY = /出差\s*(?:补贴|津贴|补助|报销|费用|经验|限制|障碍|记录|意愿)/u;
const LOW_TRAVEL = /\b(?:occasional(?:ly)?|rare(?:ly)?|infrequent(?:ly)?|minimal|limited|little)\s+(?:(?:business|domestic|international|overnight)\s+)*(?:travel|business trips?)\b|\b(?:travel|business trips?)\s+(?:(?:is|are)\s+)?(?:occasional(?:ly)?|rare(?:ly)?|infrequent(?:ly)?|minimal|limited|little)\b|(?:偶尔|偶发|少量|低频|很少|极少|(?<![不减多])少)(?:需(?:要)?|安排|国内|国际)?出差|出差(?:频率|次数|仅|为)?\s*(?:偶尔|少量|低频|较少|很少|少|不多|较低)|出差[^，。;；、]{0,8}年[度均]?\s*[一两二1-2]\s*次/i;
const HIGH_TRAVEL = /\b(?:frequent(?:ly)?|regular(?:ly)?|extensive|substantial)\s+(?:(?:business|domestic|international|overnight)\s+)*(?:travel|business trips?)\b|\b(?:travel|business trips?)\s+(?:(?:is|are)\s+)?(?:frequent(?:ly)?|regular(?:ly)?|extensive|substantial)\b|(?:频繁|经常|定期|长期)(?:需要|安排|国内|国际)?出差|出差(?:较为|较)?(?:频繁|频密)|长期驻场/i;
const REQUIRED_TRAVEL = /\bmust (?:be able to )?travel|\btravel (?:is )?required\b|\brequired to travel\b|(?:必须|需(?:要)?|要求)出差/i;
const CONDITIONAL = /\b(?:except|but|unless|if|subject to|as needed|depending on|potentially|at least|or more|or higher)\b|除非|例外|除外|但[是需]|按需|视项目|不低于|至少|以上|少不了/i;
// A floor or an explicitly rejected cap cannot establish an upper limit.
const TRAVEL_FLOOR = /(?:[>≥]=?|(?<!不)(?:超过|高于|大于)|不止|最少|起码|下限|(?<!no )(?<!not )\b(?:more than|greater than|over|minimum(?: of)?|not limited to|above))\s*\d|\d\s*%\s*(?:\+|起|及以上|minimum\b)/i;
const PERCENT_RANGE = String.raw`(\d{1,3}(?:\.\d+)?)\s*%?\s*(?:[-–~至到]|to)\s*(\d{1,3}(?:\.\d+)?)\s*%|(\d{1,3}(?:\.\d+)?)\s*%`;
const TRAVEL_PERCENTAGES = [
  new RegExp(String.raw`(?:\btravel\b|出差)(?:\s+(?:is|of|up|to|about|around|roughly|approximately|expected|required|estimated|at|maximum|limited)|[\s:：≤-]|比例|占比|约占|时间|最多|不超过){0,12}(?:${PERCENT_RANGE})`, "gi"),
  new RegExp(String.raw`(?:${PERCENT_RANGE})\s*(?:business\s+)?(?:travel\b|出差)`, "gi"),
];

const NEGATED_TRAVEL_PROMISE = /(?:并非|不是|并不|不接受|不能|不允许|无法|不少|不)(?:完全)?(?:不(?:需要)?|无(?:需)?|零|少量?|偶尔|低频)出差|不出差(?:者|的)?\s*(?:勿扰|勿投|不(?:予)?(?:录用|考虑|接受)|请勿|不行|不可|不能)|不(?:能|愿|可)出差|无法出差|(?:无需|不需要|不必|不要求)(?:频繁|经常|定期|长期)出差|不(?:一定|保证|承诺)(?:无需|不|少)出差|\b(?:not|never|cannot guarantee)\s+(?:no|minimal|occasional|limited|infrequent|little)\s+travel\b|\btravel\s+is\s+not\s+(?:minimal|limited|occasional|infrequent)\b/i;

function travelLevel(clause: string): TravelLevel {
  const deniesTravel = NO_TRAVEL.test(clause);
  if (NEGATED_TRAVEL_PROMISE.test(clause) || (deniesTravel && TRAVEL_NON_DUTY.test(clause))) return "mentioned";
  const field = TRAVEL_FIELD.exec(clause);
  const value = field ? clause.slice(field.index + field[0].length).trim() : undefined;
  const percentages = TRAVEL_PERCENTAGES.flatMap(pattern => Array.from(clause.matchAll(pattern),
    match => Number(match[2] ?? match[3])));
  // A travel statement can disclose several ceilings, e.g. by region or season.
  const limits = value ?? (percentages.length ? clause.match(/(?:[,、]|\band\b)(.*)/iu)?.[1] : undefined);
  if (limits !== undefined) {
    percentages.push(...Array.from(limits.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g), match => Number(match[1])));
  }
  const ceiling = percentages.length ? Math.max(...percentages) : undefined;
  if (HIGH_TRAVEL.test(clause) || (value !== undefined && /^(?:frequent|regular|extensive|经常|频繁)/i.test(value))
    || (ceiling !== undefined && ceiling > 10)) return "required";

  const low = LOW_TRAVEL.test(clause) || (value !== undefined && /^(?:occasional|rare|infrequent|偶尔|少量|低频)/i.test(value))
    || (ceiling !== undefined && ceiling > 0);
  const none = deniesTravel || (value !== undefined && NO_VALUE.test(value)) || ceiling === 0;
  if ((low && none) || ((low || none) && (CONDITIONAL.test(clause) || TRAVEL_FLOOR.test(clause) || CLAUSE_UNCERTAIN_OR_HISTORICAL.test(clause)))) return "mentioned";
  if ((low || none) && ceiling === undefined
    && REQUIRED_TRAVEL.test(clause.replace(TRAVEL_FIELD, "").replace(NO_TRAVEL, "").replace(LOW_TRAVEL, ""))) return "mentioned";
  if (low) return "low-frequency";
  if (none) return "not-required";
  if (REQUIRED_TRAVEL.test(clause) && (value === undefined || value === "")) return "required";
  return "mentioned";
}

const TRAVEL_SCOPE = /\b(?:domestic(?:ally)?|international(?:ly)?|overseas|peak (?:season|period)s?)\b|国内|境内|境外|海外|国外|国际|高峰期?|旺季/iu;
const COMPENSATION = /\b(?:bonus(?:es)?|commission|salary|pay|compensation|equity|incentives?|raise|wages?)\b|奖金|薪资|薪酬|年薪|底薪|工资|提成|绩效|涨薪|补贴|津贴/iu;
function continuesTravelLimits(first: string, next: string) {
  if (!TRAVEL_FIELD.test(first) && !(TRAVEL.test(first) && /[%％]/u.test(first) && TRAVEL_SCOPE.test(next))) return false;
  return !COMPENSATION.test(next)
    && /^\s*(?:(?:domestic|international|overseas|国内|境内|境外|海外|国外|国际|高峰期?|旺季)\s*[:：])?[^:：%％]{0,32}[0-9０-９]\s*[%％]/iu.test(next);
}

/** Common interpretation for Atlas and official-site job watch. Values are
 * evidence about this posting, not a contract. Quote exact source substrings. */
export function assessTravel(text: string): { travel: TravelLevel; quotes: string[] } {
  if (!TRAVEL.test(text)) return { travel: "unknown", quotes: [] };
  // Workday may break after a label. Within a field, preserve comma-separated
  // regional limits together, but do not consume an unrelated label (e.g. Bonus:).
  const sentences = text.split(/(?<=[。！!?？;；])|(?<=\.)\s+|(?<![:：][^\S\r\n]{0,20}\r?)\n|\b(?:and|with)\s+(?=(?:occasional|rare|regular|frequent)\b)/iu);
  const clauses = sentences.flatMap((line, index) => {
    // A colonless heading and a numeric answer are sometimes separate Workday fields.
    const answer = sentences[index + 1] ?? "";
    const sentence = /^\s*travel required\s*$/i.test(line)
      && /^\s*(?:(?:estimated|approximately|up to)\s+)?\d{1,3}(?:\.\d+)?\s*(?:%|[-–~]|to\b)/i.test(answer)
      ? line + "\n" + answer : line;
    const parts = sentence.split(/([,，、]|\band\b(?=[^,，、%％]{0,32}[%％]))(?!\s*(?:except\b|unless\b|but\b|除非|但是|但需|视情况|按需))/iu);
    const groups: string[] = [];
    let current = parts[0]!;
    let first = current;
    for (let i = 1; i < parts.length; i += 2) {
      const next = parts[i + 1]!;
      if (continuesTravelLimits(first, next)) {
        current += parts[i]! + next;
      } else {
        groups.push(current);
        current = next;
        first = next;
      }
    }
    groups.push(current);
    return groups;
  });
  const evidence = clauses.map(clause => clause.trim()).filter(clause => TRAVEL.test(clause))
    .map(clause => ({ clause, level: travelLevel(clause.normalize("NFKC")) }));
  const levels = new Set(evidence.map(item => item.level));
  const travel = levels.has("required") ? "required"
    : levels.has("mentioned") || (levels.has("low-frequency") && levels.has("not-required")) ? "mentioned"
    : levels.has("low-frequency") ? "low-frequency" : levels.has("not-required") ? "not-required" : "unknown";
  const quotes = evidence.sort((a, b) => Number(b.level === travel) - Number(a.level === travel))
    .slice(0, 2).map(({ clause }) => {
      const start = Math.max(0, clause.search(TRAVEL) - 140);
      return clause.slice(start, start + 430);
    });
  return { travel, quotes };
}

const CLAUSE_UNCERTAIN_OR_HISTORICAL =
  /[?？]|不保证|不能保证|不一定|无法保证|不承诺|取消|曾经|以前|可能|视情况|待确认|待核实|待定|是否|能否|例如|举例|此前|未必|\b(?:previously|formerly|may|might|could|not guaranteed|if possible)\b/iu;

const DOUBLE_REST = /双休|周六[、和及与]?周[日天]均?休息|\b(?:weekends?|saturdays? (?:and|&) sundays?)\s+(?:are\s+)?off\b/iu;
const WEEKEND_CONFLICT = /(?:排班|轮休|周中|工作日|不固定|隔周|单周|双周|单|每月)双休|双休(?:不固定|不保证|无法保证|轮休|待定|制[未不]|[或/]单休)|双休[，,。 ]{0,4}(?:按需|视情况|无法保证|不保证|待定|视项目)|\b(?:alternat(?:e|ing) weekends?|every other weekend off|one weekend off|weekends? off (?:is |are )?not)\b/iu;
const WEEKEND_DUTY_ZH = /(?:周末|周[六日天]|双休)(?:需(?:要)?|须|照常|经常|偶尔|可能)?(?:安排|参与|参加)?(?:轮流|轮换|轮番|轮转|交替)?(?:上班|值班|轮班|轮值|加班|调休|值守|到岗|出勤)/u;
const WEEKEND_DUTY_EN = /(?<!\bno )(?<!\bnot )\b(?:(?:work(?:ing)?|on[- ]call|on duty)(?: on)? (?:weekends?|saturdays?|sundays?)|(?:weekend|saturday|sunday) (?:on[- ]call|duty|shifts?|rotations?|work)(?! (?:is |are )?not\b))\b/iu;
const WEEKEND_EXCEPTION = /双休(?:制)?(?:\s*[(（,，])?\s*(?:非|不(?:是|在))周末(?=[)）.。,\s，；;]|$)|\b(?:weekends?|saturdays? (?:and|&) sundays?)\s+(?:are\s+)?off(?:\s*[(,])?\s*(?:except|unless|excluding|subject to)\b/iu;
function conflictsWithWeekends(text: string) {
  return WEEKEND_CONFLICT.test(text) || WEEKEND_EXCEPTION.test(text) || WEEKEND_DUTY_ZH.test(text) || WEEKEND_DUTY_EN.test(text);
}
const NEGATED_DOUBLE_REST =
  /(?:非|无|并非|拒绝|取消|无法保证|不(?:是|提供|支持|实行|采用|搞|享受|承诺|能|能保证|保证|一定|可|含|包|接受)?)\s*(?:周末|固定)?(?:双休|周六[、和及与]?周[日天]均?休息)|\b(?:no|not|without)\s+(?:guaranteed\s+)?weekends?\s+(?:are\s+)?off\b/iu;
const NEGATED_ALTERNATING_WEEK =
  /非大小周|无大小周|并非大小周|不(?:是|搞|实行|采用|提供|支持)?大小周|拒绝大小周/u;
const NEGATED_SINGLE_REST =
  /(?:非|无|并非|拒绝|不(?:是|搞|实行|采用|提供|支持)?)单休/u;
const NEGATED_HOURS =
  /(?:并非|不是|不止|超过|不仅)(?:每天|每日|日工作|日工时|工作日每天)|\bnot\s+\d{1,2}(?:\.\d+)?\s*(?:hours?|hrs?)\s*(?:per|a|\/)\s*day\b/iu;
const NEGATED_HYBRID =
  /(?:非|无|并非|拒绝|不(?:是|提供|支持|实行|允许)?)\s*混合(?:办公)?|\b(?:no|not)\s+hybrid(?:\s+(?:work|working))?\b/iu;
const NEGATED_FULL_REMOTE =
  /(?:非|并非|拒绝|不(?:是|提供|支持|实行|允许|能)?|无法)\s*(?:全远程|完全远程|远程)|\b(?:no|not)\s+(?:fully|100%)\s*remote\b|\bno\s+remote\b/iu;
const NEGATED_WFH_OR_REMOTE =
  /(?:不可|不能|无法|不支持|不提供|不允许|并非|不是|非|不)\s*(?:居家(?:办公)?|可?远程(?:办公)?)|\b(?:no|not)\s+work\s+from\s+home\b/iu;
const NO_OVERTIME_PATTERN =
  /不需要加班|无需加班|无加班要求|不要求加班|不加班|no\s+overtime/iu;
const OVERTIME_REQUIRED_PATTERN = /(?:需要加班|需加班)/u;
const SHIFT_OR_ONCALL_PATTERN = /轮班|值班|\bon[-.\s]?call\b/iu;
const NEGATED_SHIFT_OR_ONCALL =
  /(?:不需要|无需|不要求|不|无|非)(?:轮班|值班)|\b(?:no|not)\s+on[-.\s]?call\b/iu;

/** Conservative literal claims only. No inference from employer names, 955 lists or missing fields. */
export function extractWorkingConditions(text: string, context: Pick<WorkingConditionClaim, "origin" | "sourceUrl" | "observedAt">, options: { includeTravel?: boolean } = {}): WorkingConditionClaim[] {
  const claims: WorkingConditionClaim[] = [];
  const add = (kind: WorkingConditionClaim["kind"], value: string, quote: string) => {
    if (!claims.some(claim => claim.kind === kind && claim.value === value)) claims.push({ ...context, kind, value, quote, verification: "source-stated" });
  };
  const bounded = text.slice(0, 100_000);
  const weekendConflict = conflictsWithWeekends(bounded);
  for (const raw of bounded.split(/[。；;\n，,]+|\.(?=\s|$)/u)) {
    const quote = raw.trim();
    if (!quote || quote.length > 240) continue;
    // Do not turn speculation, questions, examples or historical policies into a positive promise.
    if (CLAUSE_UNCERTAIN_OR_HISTORICAL.test(quote)) continue;

    // Negation checks are scoped per claim type so compound clauses (e.g. "不需要加班且双休", "非大小周、双休")
    // preserve independent positive claims without emitting negated ones.
    if (DOUBLE_REST.test(quote) && !NEGATED_DOUBLE_REST.test(quote) && !weekendConflict) {
      add("weekly-rest", "双休", quote);
    }
    if (/大小周/u.test(quote) && !NEGATED_ALTERNATING_WEEK.test(quote)) {
      add("weekly-rest", "大小周", quote);
    }
    if (/单休/u.test(quote) && !NEGATED_SINGLE_REST.test(quote)) {
      add("weekly-rest", "单休", quote);
    }

    const hours = quote.match(/(?:每天|每日|日工作|日工时|工作日每天)\s*(\d{1,2}(?:\.\d+)?)\s*(?:个)?小时/u)
      ?? quote.match(/(\d{1,2}(?:\.\d+)?)\s*(?:hours?|hrs?)\s*(?:per|a|\/)\s*day/iu);
    if (hours && Number(hours[1]) > 0 && Number(hours[1]) <= 24 && !NEGATED_HOURS.test(quote)) {
      add("hours-per-day", `日工时${hours[1]}小时`, quote);
    }

    if (/混合办公|hybrid\s+(?:work|working)/iu.test(quote) && !NEGATED_HYBRID.test(quote)) {
      add("work-mode", "混合办公", quote);
    }
    if (/全远程|完全远程|fully\s+remote|100%\s*remote/iu.test(quote)) {
      if (!NEGATED_FULL_REMOTE.test(quote)) add("work-mode", "全远程", quote);
    } else if (/居家办公|可远程办公|work\s+from\s+home/iu.test(quote) && !NEGATED_WFH_OR_REMOTE.test(quote)) {
      add("work-mode", "可居家／远程", quote);
    }

    const statesNoOvertime = NO_OVERTIME_PATTERN.test(quote);
    if (statesNoOvertime) {
      add("overtime", "无加班要求", quote);
    }
    const statesOvertimeRequired = OVERTIME_REQUIRED_PATTERN.test(quote) && !statesNoOvertime;
    const statesShiftOrOnCall = SHIFT_OR_ONCALL_PATTERN.test(quote) && !NEGATED_SHIFT_OR_ONCALL.test(quote);
    if (statesOvertimeRequired || statesShiftOrOnCall) {
      add("overtime", "加班／值班声明", quote);
    }
  }
  if (options.includeTravel) {
    const { travel, quotes } = assessTravel(bounded);
    const quote = quotes[0];
    if (quote && travel !== "unknown" && travel !== "mentioned") {
      add("travel", travel === "not-required" ? "无需出差" : travel === "low-frequency" ? "少量出差" : "有出差要求", quote);
    }
  }
  return claims;
}

type Posting = Pick<CanonicalJob, "title" | "description">;
const conditionCache = new WeakMap<Posting, { title: string; description: string; weekends?: boolean; lowTravel?: boolean }>();

/** Only invoked for active filters. A silent, contradictory or ambiguous JD
 * cannot qualify from an employer label, another position, or a missing value. */
export function matchesWorkingConditions(job: Posting, filters: readonly WorkingConditionFilter[]): boolean {
  if (!filters.length) return true;
  const { title: { value: title }, description } = job;
  // Avoid accepting a positive prefix with a potentially contradictory tail.
  if (title.length + description.length + 1 > 100_000) return false;
  let stored = conditionCache.get(job);
  if (!stored || stored.title !== title || stored.description !== description) {
    stored = { title, description };
    conditionCache.set(job, stored);
  }
  if (filters.includes("weekends-off")) {
    if (stored.weekends === undefined) {
      const text = `${title}\n${description}`;
      const rest = DOUBLE_REST.test(text) && !NEGATED_DOUBLE_REST.test(text)
        ? extractWorkingConditions(text, { origin: "job-text" }).filter(item => item.kind === "weekly-rest") : [];
      stored.weekends = rest.length === 1 && rest[0]?.value === "双休";
    }
    if (!stored.weekends) return false;
  }
  if (filters.includes("little-travel")) {
    if (stored.lowTravel === undefined) {
      const { travel } = assessTravel(`${title}\n${description}`);
      stored.lowTravel = travel === "not-required" || travel === "low-frequency";
    }
    if (!stored.lowTravel) return false;
  }
  return true;
}
