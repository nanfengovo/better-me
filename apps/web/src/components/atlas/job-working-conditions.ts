export type WorkingConditionClaim = {
  kind: "weekly-rest" | "hours-per-day" | "work-mode" | "overtime";
  value: string;
  quote: string;
  sourceUrl?: string;
  observedAt?: string;
  origin: "card-excerpt" | "job-text";
  verification: "source-stated";
};

const CLAUSE_UNCERTAIN_OR_HISTORICAL =
  /[?？]|不保证|不能保证|取消|曾经|以前|可能|视情况|待确认|待核实|例如|举例|\b(?:previously|may|might)\b/iu;

const NEGATED_DOUBLE_REST =
  /(?:非|无|并非|拒绝|不(?:是|提供|支持|实行|采用|搞)?)\s*(?:周末)?双休|\b(?:no|not)\s+weekends?\s+off\b/iu;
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
export function extractWorkingConditions(text: string, context: Pick<WorkingConditionClaim, "origin" | "sourceUrl" | "observedAt">): WorkingConditionClaim[] {
  const claims: WorkingConditionClaim[] = [];
  const add = (kind: WorkingConditionClaim["kind"], value: string, quote: string) => {
    if (!claims.some(claim => claim.kind === kind && claim.value === value)) claims.push({ ...context, kind, value, quote, verification: "source-stated" });
  };
  for (const raw of text.slice(0, 100_000).split(/[。；;\n，,]+/u)) {
    const quote = raw.trim();
    if (!quote || quote.length > 240) continue;
    // Do not turn speculation, questions, examples or historical policies into a positive promise.
    if (CLAUSE_UNCERTAIN_OR_HISTORICAL.test(quote)) continue;

    // Negation checks are scoped per claim type so compound clauses (e.g. "不需要加班且双休", "非大小周、双休")
    // preserve independent positive claims without emitting negated ones.
    if (/双休|周末双休|weekends?\s+off/iu.test(quote) && !NEGATED_DOUBLE_REST.test(quote)) {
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
  return claims;
}
