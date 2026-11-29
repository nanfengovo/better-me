import { z } from "zod";

/**
 * Foreign-employer decision signals extracted from the literal job title and description.
 *
 * Deterministic and evidence-quoted: a signal is emitted only when the text states it
 * explicitly, and every value carries a verbatim quote (a substring of the title or the
 * description). Missing signal = unknown. No model inference, no employer-name or location
 * guessing. Negations ("非外包", "不接受远程"), uncertain wording ("可能", "may"),
 * client/customer service descriptions ("为客户提供外包服务") and product descriptions
 * ("remote monitoring product", "远程运维平台") never become signals.
 */
export const FOREIGN_SIGNAL_LIMITS = Object.freeze({ textLength: 30_000, quoteLength: 240 });

const QuoteSchema = z.string().min(1).max(FOREIGN_SIGNAL_LIMITS.quoteLength);
const DaysSchema = z.number().int().min(1).max(7);
export const EmploymentSignalSchema = z.enum(["fte", "contractor"]);
export const EmploymentSignalFilterSchema = z.enum(["fte", "contractor", "exclude-contractor"]);
export const WorkArrangementSignalSchema = z.enum(["remote", "hybrid", "on-site"]);
export const EnglishSignalSchema = z.enum(["working-env", "reading-writing"]);
export const TeamRoleSignalSchema = z.enum(["rnd-center", "global-support", "regional-sales"]);
export const RemoteEligibleRegionGroupSchema = z.enum(["china-apac"]);
export const ForeignDecisionSignalsSchema = z.object({
  employment: z.object({ value: EmploymentSignalSchema, quote: QuoteSchema }).strict().optional(),
  workArrangement: z.object({
    value: WorkArrangementSignalSchema, quote: QuoteSchema,
    daysInOffice: DaysSchema.optional(), daysRemote: DaysSchema.optional(),
  }).strict().optional(),
  english: z.object({ value: EnglishSignalSchema, quote: QuoteSchema }).strict().optional(),
  teamRole: z.object({ value: TeamRoleSignalSchema, quote: QuoteSchema }).strict().optional(),
}).strict();

export type SignalEvidence<T> = { value: T; quote: string };
export type EmploymentSignal = z.infer<typeof EmploymentSignalSchema>;
export type EmploymentSignalFilter = z.infer<typeof EmploymentSignalFilterSchema>;
export type WorkArrangementSignal = z.infer<typeof WorkArrangementSignalSchema>;
export type EnglishSignal = z.infer<typeof EnglishSignalSchema>;
export type TeamRoleSignal = z.infer<typeof TeamRoleSignalSchema>;
export type RemoteEligibleRegionGroup = z.infer<typeof RemoteEligibleRegionGroupSchema>;
export type ForeignDecisionSignals = {
  employment?: SignalEvidence<EmploymentSignal>;
  workArrangement?: SignalEvidence<WorkArrangementSignal> & { daysInOffice?: number; daysRemote?: number };
  english?: SignalEvidence<EnglishSignal>;
  teamRole?: SignalEvidence<TeamRoleSignal>;
};

type Context = { sentence: string; start: number; end: number; before: string; after: string };
type Rule<T extends string> = {
  re: RegExp; value: T;
  /** The phrase already contains its own negation (e.g. "非外包", "不接受远程"). */
  selfNegating?: boolean;
  /** Client-site phrases are contractor evidence even when the sentence mentions clients. */
  clientSafe?: boolean;
  skip?: (context: Context) => boolean;
};

// Sentence delimiter scan mirrors job-search-rules; question marks stay inside the sentence
// so the uncertainty guard can see them, without allocating split arrays.
const SENTENCE_DELIM = /[?？]|[。！；;\r\n•●▪■◆]+|[.!](?=\s|$)/gu;
function visitSentences(text: string, visit: (sentence: string) => void): void {
  if (!text) return;
  SENTENCE_DELIM.lastIndex = 0;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = SENTENCE_DELIM.exec(text)) !== null) {
    const token = match[0];
    if (token === "?" || token === "？") {
      const end = match.index + 1;
      if (end - start >= 2) visit(text.slice(start, end));
      start = end;
    } else {
      if (match.index - start >= 2) visit(text.slice(start, match.index));
      start = match.index + token.length;
    }
  }
  if (text.length - start >= 2) visit(text.slice(start));
}
const UNCERTAIN = /[?？]|可能|视情况|待确认|待定|不排除|或许|是否|能否|\b(?:may|might|possibly|perhaps|tbd|to be (?:confirmed|determined))\b/iu;
const ZH_NEGATION = /(?:非|不是|并非|无需|无须|毋须|不需要|不需|不必|不用|不要求|不接受|不支持|不提供|不涉及|不属于|不允许|不可|不能|无法|拒绝|没有|无|不)(?:长期|短期|固定|强制|任何|频繁)?\s*$/u;
const EN_NEGATION = /\b(?:no|not|non|without|never|nor)\b[\s-]*(?:(?:a|an|any|the|be|is|are|requires?|required|offers?|offered|allows?|allowed|provides?|provided|possible|eligible|for|considered|open to|currently)\s+)*$/iu;
const SUFFIX_NEGATION = /^\s*(?:勿扰|勿投|免谈|请绕行|绕行|不考虑|不接受|者勿|(?:is\s+|are\s+)?not\s+(?:possible|available|offered|supported|allowed|an option|required|necessary)|isn['’]t)/iu;
const CLIENT_SERVICE = /为客户提供|向客户提供|帮助客户|服务客户|(?:提供|承接|从事|开展|管理)[^，,。]{0,8}(?:外包|派遣|驻场)(?:服务|业务|项目)|外包(?:服务|服务商|供应商|平台|业务|行业|管理)|\b(?:outsourcing|staffing|contractor|vendor|freelanc\w*)\s+(?:platform|services?|company|firm|provider|marketplace|management|business|industry|solutions?)\b|\bfor\s+(?:our\s+)?(?:clients|customers)\b/iu;
const MANAGES_VENDORS = /(?:管理|对接|协调|带领|监督|考核|管控|招聘|培训)[^，,。]{0,6}$|\b(?:manag(?:e|es|ing)|oversee(?:s|ing)?|coordinat(?:e|es|ing)|supervis(?:e|es|ing)|hire|hiring|engag(?:e|es|ing)|onboard(?:ing)?)\s+(?:\w+\s+){0,3}$/iu;
const REMOTE_PRODUCT_SUFFIX = /^\s*(?:(?:的)?(?:运维|监控|控制|诊断|升级|协助|支持|服务|会议|协作|教育|医疗|桌面|平台|系统|软件|产品|技术|面试|调试|访问|连接|通信|操控|驾驶|传感|管理|工具|方案|解决方案|设备|应用|功能|场景|客户)|(?:monitoring|control|controls|sensing|access|desktop|support|sensors?|management|diagnostics?|devices?|patients?|surgery|operations?|software|platforms?|systems?|tools?|products?|services?|solutions?|technolog(?:y|ies)|features?|applications?|clients?|collaboration|interviews?|debugging|connectivity|teams?|monitor)\b)/iu;
const PRODUCT_SUBJECT = /(?:帮助|助力|赋能|让|使|为|服务)[^，,]{0,12}(?:用户|客户|企业)[^，,]{0,6}$|(?:产品|平台|系统|软件|工具|方案|应用)[^，,]{0,8}$|\b(?:products?|platforms?|software|tools?|solutions?|apps?|services?|systems?)\b[^,]{0,40}$|\b(?:help(?:s|ing)?|enabl(?:e|es|ing)|empower(?:s|ing)?)\s+(?:\w+\s+){0,3}(?:to\s+)?$/iu;
const ONSITE_SERVICE_SUFFIX = /^\s*(?:support|visits?|customer|client|service|services|installation|commissioning|training|meetings?|interviews?|presence|at\s+(?:customer|client))/iu;
const HYBRID_PRODUCT_SUFFIX = /^\s*(?:cloud|apps?|mobile|native|integration|infrastructure|architecture|vehicles?|ev\b|powertrain|search|models?|it\b|solutions?|systems?|platforms?|bonding|engines?|electric|cars?|networks?|storage|deployments?|multi-cloud|on-prem|kubernetes|approach|methodolog\w*|environments?\s+(?:on|across)|work\s*loads?|workloads?|云|应用|开发|架构|部署|动力)/iu;
const HYBRID_CONTEXT_AFTER = /^\s*(?:work(?:ing)?|role|position|job|model|schedule|arrangement|policy|setup|opportunity|office|[(（\-–:：,，|)）]|$)/iu;
const HYBRID_CONTEXT_BEFORE = /(?:location|work(?:place)?\s*(?:type|mode|model|arrangement|style)?|workplace|is|are|be|this|offer|offers|offering|[(（:：,，|\-–])\s*(?:a\s+)?$/iu;
const OCCASIONAL = /^\s*(?:\w+\s+){0,3}(?:occasionally|when\s+needed|as\s+needed|sometimes|on\s+occasion|part\s+of\s+the\s+time)\b|^\s*(?:偶尔|部分时间|必要时|视需要)/iu;
const TITLE_TEAM_PRODUCT_AFTER = /^\s*(?:系统|平台|开发|工具|产品|数据|中台|算法|软件|system|platform|tools?|software|data|engineering)/iu;
const BEFORE_INTERNSHIP_CONVERSION = /(?:转|转为|转成|成为|录用为|留用为)\s*$/u;

const N = "(\\d|one|two|three|four|five|一|二|两|三|四|五)";
const RANGE = `(?:\\s*(?:-|–|~|～|至|到|to|or)\\s*${N})?`;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5 };
function parseDays(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = /^\d$/.test(value) ? Number(value) : NUMBER_WORDS[value.toLowerCase()];
  return parsed !== undefined && parsed >= 1 && parsed <= 7 ? parsed : undefined;
}
const ZH_OFFICE = "(?:到岗|到公司|坐班|在办公室|进办公室|线下办公|现场办公|办公室办公|在公司办公|回公司|到办公室)";
const ZH_HOME = "(?:居家|在家|远程|WFH|wfh)";
const ZH_WEEK = "(?:每周|一周|每星期|每个星期)";
const DAY_RULES: Array<{ re: RegExp; kind: "office" | "remote" }> = [
  { kind: "office", re: new RegExp(`\\b${N}${RANGE}\\s*days?\\s*(?:a|per|each|\\/)?\\s*(?:week\\s*)?(?:(?:in|at|from)\\s+(?:the\\s+|our\\s+|an?\\s+)?(?:office|workplace)|on[- ]?site|in[- ]office|in[- ]person)`, "giu") },
  { kind: "office", re: new RegExp(`(?:in[- ]office|in\\s+the\\s+office|on[- ]?site|in[- ]person)\\s*(?:for\\s+)?${N}${RANGE}\\s*days?`, "giu") },
  { kind: "remote", re: new RegExp(`\\b${N}${RANGE}\\s*days?\\s*(?:a|per|each|\\/)?\\s*(?:week\\s*)?(?:remote(?:ly)?|from\\s+home|wfh|working\\s+from\\s+home|at\\s+home)`, "giu") },
  { kind: "remote", re: new RegExp(`(?:remote(?:ly)?|wfh|work(?:ing)?\\s+from\\s+home)\\s*(?:for\\s+)?${N}${RANGE}\\s*days?`, "giu") },
  { kind: "office", re: new RegExp(`${ZH_WEEK}\\s*(?:需|需要|要求|至少)?\\s*${ZH_OFFICE}\\s*${N}${RANGE}\\s*天`, "giu") },
  { kind: "office", re: new RegExp(`${ZH_WEEK}\\s*(?:需|需要|要求|至少)?\\s*${N}${RANGE}\\s*天\\s*${ZH_OFFICE}`, "giu") },
  { kind: "remote", re: new RegExp(`${ZH_WEEK}\\s*(?:可|可以|有|享有|支持)?\\s*${N}${RANGE}\\s*天\\s*(?:可)?\\s*${ZH_HOME}`, "giu") },
  { kind: "remote", re: new RegExp(`${ZH_WEEK}\\s*(?:可|可以|支持)?\\s*${ZH_HOME}(?:办公|工作)?\\s*${N}${RANGE}\\s*天`, "giu") },
];

const EMPLOYMENT_QUICK = /外包|驻场|派遣|外派|派驻|乙方|客户(?:现场|公司|处)|正式|正编|编制|直签|劳动合同|contract|vendor|outsourc|third[- ]party|c2c|corp[- ]to[- ]corp|1099|staff\s+aug|client|permanent|\bfte\b|direct\s+(?:hire|employee)|regular|type\s*[:：]/iu;
const ARRANGEMENT_QUICK = /远程|居家|在家|混合|坐班|到岗|回公司|现场办公|线下|办公室|到公司|remote|hybrid|on[- ]?site|in[- ]office|office|from\s+home|wfh|in[- ]person/iu;
const ENGLISH_QUICK = /英语|英文|海外|国外|全球|外籍|欧美|总部|cet|english|global|overseas|international|report|headquarters/iu;
const TEAM_QUICK = /研发|研究院|创新中心|共享服务|支持中心|销售|业务|市场|r\s*&\s*d|research|engineering|innovation|technology|development|support|service|sales|revenue|business/iu;

const EMPLOYMENT_RULES: Array<Rule<EmploymentSignal>> = [
  // Contractor: the role itself is outsourced, dispatched or stationed at a client.
  { value: "contractor", re: /(?:本|该|此)?(?:岗位|职位|职务|用工|招聘|工作|合同|员工)(?:性质|形式|类型|方式)?\s*(?:为|是|属于|系|：|:)\s*(?:人力)?(?:外包|劳务派遣|派遣|驻场|外派)/giu },
  { value: "contractor", re: /(?:人力|项目|技术|软件)?外包(?:岗位?|职位|员工|人员|性质|形式|合同|身份|编制|用工|模式)/giu, skip: ({ before }) => MANAGES_VENDORS.test(before) },
  { value: "contractor", re: /驻场(?:开发|办公|工作|支持|运维|实施|测试|人员|岗位?|形式|模式)?/giu },
  { value: "contractor", re: /劳务派遣|派遣制|人力派遣|派遣(?:员工|岗位?|人员)|第三方派遣|(?:签约|签订|签署)(?:于)?(?:第三方|外包公司|派遣公司|人力(?:资源)?公司)|乙方(?:员工|身份|驻场)/giu, skip: ({ before }) => MANAGES_VENDORS.test(before) },
  { value: "contractor", clientSafe: true, re: /外派(?:至|到|去)?客户|派驻(?:至|到)?客户|驻(?:扎)?(?:在)?客户(?:现场|公司|处)(?:办公|工作)/giu },
  { value: "contractor", re: /\b(?:this|the)\s+(?:role|position|job)\s+is\s+(?:an?\s+)?(?:outsourced|contract(?:or)?|vendor|third[- ]party|temporary|temp)\b/giu },
  { value: "contractor", re: /\b(?:contract|contractor|contract[- ]to[- ]hire|temp(?:orary)?|vendor|outsourced|third[- ]party)\s+(?:role|position|job|opportunity|assignment|engagement|basis|resource)\b/giu, skip: ({ before }) => MANAGES_VENDORS.test(before) },
  { value: "contractor", re: /\bas\s+an?\s+(?:independent\s+)?contractor\b|\bindependent\s+contractor\b|\b(?:c2c|corp[- ]to[- ]corp|staff\s+augmentation)\b|\b1099\s+(?:contract|contractor|basis|position)\b/giu, skip: ({ before }) => MANAGES_VENDORS.test(before) },
  { value: "contractor", clientSafe: true, re: /\b(?:employed|engaged|hired)\s+(?:by|through|via)\s+(?:a\s+|an\s+|our\s+|the\s+)?(?:vendor|staffing\s+(?:agency|firm|partner)|third[- ]party|agency|outsourcing\s+(?:partner|company|firm))\b/giu },
  { value: "contractor", clientSafe: true, re: /\b(?:placed|deployed|based|stationed|work(?:ing)?)\s+(?:at|on|in)\s+(?:our\s+|the\s+|a\s+)?client(?:'s|s'|’s)?\s+(?:site|premises|office|location)s?\b/giu },
  { value: "contractor", re: /\b(?:worker|employment|job|contract|position)\s+type\s*[:：]\s*(?:contract(?:or)?|temporary|temp|vendor|contingent)\b/giu },
  // FTE: direct, permanent employment stated by the posting.
  { value: "fte", selfNegating: true, re: /(?:非|不是|并非)(?:外包|派遣|劳务派遣)/gu },
  { value: "fte", re: /正式员工|正式编制|(?<![修校纠改订更公])正编(?![码辑写号])|编制内(?:员工|岗位)?|(?:公司|甲方|企业|总部|厂商|原厂)直签|直接签(?:订|署)?劳动合同|(?:岗位|职位|用工)(?:性质|形式|类型)\s*[:：为是]?\s*(?:全职)?(?:正式|正编)/gu,
    skip: ({ before, after }) => BEFORE_INTERNSHIP_CONVERSION.test(before) || /(?:可|有机会|表现优秀(?:者)?)(?:转|转为|成为)?\s*$/u.test(before) || /^\s*(?:同等|一样|相同)/u.test(after) },
  { value: "fte", re: /\b(?:worker|employment|job|contract|position)\s+type\s*[:：]\s*(?:regular|permanent|employee)\b/giu },
  { value: "fte", re: /\bpermanent\s+(?:(?:full[- ]time|remote|hybrid|on[- ]?site)\s+)*(?:role|position|job|contract|employee|employment|hire|full[- ]time|opportunity|basis)\b|\bfull[- ]time,?\s+permanent\b|\b(?:fte|direct\s+hire|direct\s+employee)\b|\bregular\s+(?:full[- ]time\s+)?(?:employee|position|role)\b/giu },
];
const TITLE_CONTRACTOR = [
  /[（([【]\s*(?:contract(?:or)?|contract[- ]to[- ]hire|temp(?:orary)?|vendor|外包|驻场|派遣|劳务派遣|外派)\s*(?:岗位?|role|position)?\s*[)）\]】]/iu,
  /(?:^|[\s\-–|·])contractor(?:$|[\s\-–|·])/iu,
  /[-–|·]\s*(?:contract|contract[- ]to[- ]hire)\s*$/iu,
];
const TITLE_CONTRACTOR_ZH = /外包|驻场|劳务派遣|派遣/gu;
const TITLE_CONTRACTOR_ZH_SKIP_AFTER = /^\s*(?:管理|经理|主管|专员|采购|商|服务|业务|项目经理|供应商|招聘)/u;
const TITLE_FTE = /[（([【]\s*(?:fte|permanent|正式编制|正编|正式员工)\s*[)）\]】]/iu;

const ARRANGEMENT_RULES: Array<Rule<WorkArrangementSignal>> = [
  // Explicit on-site statements, including negated remote work.
  { value: "on-site", selfNegating: true, re: /(?:不接受|不支持|不提供|不可|不能|无法|不允许)\s*(?:远程|居家)(?:办公|工作)?|非远程(?:岗位?|职位|办公)?/gu },
  { value: "on-site", selfNegating: true, re: /\b(?:no|not|non)[- ]remote\b|\bremote\s+(?:work(?:ing)?\s+)?(?:is\s+)?not\s+(?:possible|available|offered|supported|allowed|an\s+option)\b/giu },
  { value: "on-site", re: /坐班|(?:工作|办公)(?:方式|模式|形式)\s*[:：为是]?\s*(?:现场|线下|坐班|到岗)|每天(?:需)?(?:到岗|到公司|坐班|到办公室)(?:办公)?|全职(?:到岗|坐班|在岗)(?:办公)?/gu },
  { value: "on-site", re: /\b(?:fully\s+|100%\s+)?(?:on[- ]?site|in[- ]office|office[- ]based)\s+(?:role|position|job|only|work(?:ing)?)\b|\b(?:location|work(?:place)?\s*(?:type|mode|model|arrangement))\s*[:：]\s*(?:on[- ]?site|in[- ]office|office[- ]based)\b|\b(?:is|be)\s+(?:a\s+|an\s+|fully\s+|100%\s+)?(?:on[- ]?site|in[- ]office|office[- ]based)\b/giu,
    skip: ({ after }) => ONSITE_SERVICE_SUFFIX.test(after) },
  // Hybrid.
  { value: "hybrid", re: /混合(?:办公|工作)(?:模式|制)?|(?:弹性|部分)(?:居家|远程)(?:办公)?|线上线下结合办公/gu, skip: ({ after }) => REMOTE_PRODUCT_SUFFIX.test(after) },
  { value: "hybrid", re: /\bhybrid\b/giu, skip: ({ sentence, before, after }) => HYBRID_PRODUCT_SUFFIX.test(after)
      || !(HYBRID_CONTEXT_AFTER.test(after) || HYBRID_CONTEXT_BEFORE.test(before) || sentence.trim().length <= 60) },
  // Remote.
  { value: "remote", re: /(?:全|完全|纯|长期|100%)\s*(?:远程|居家|在家)(?:办公|工作)?|(?:可|可以|支持|接受|允许|提供)\s*远程(?:办公|工作)|远程(?:办公|工作)(?:岗位?|职位|模式|形式|制)|(?:工作|办公)(?:方式|模式|形式|地点)\s*[:：为是]?\s*远程|远程(?:岗位?|职位)/gu,
    skip: ({ after }) => REMOTE_PRODUCT_SUFFIX.test(after) },
  { value: "remote", re: /\b(?:fully|100%|completely|entirely)\s+remote\b|\bremote[- ](?:first|only|friendly|eligible|ok)\b|\bremote\s+(?:role|position|job|opportunity|work(?:ing)?|employee|contract)\b|\bwork(?:ing)?\s+from\s+home\b|\bwork(?:ing)?\s+remotely\b|\b(?:location|work(?:place)?\s*(?:type|mode|model|arrangement|style)|workplace)\s*[:：]\s*(?:fully\s+)?remote\b|\b(?:is|are|be)\s+(?:a\s+)?(?:fully\s+)?remote\b/giu,
    skip: ({ before, after }) => REMOTE_PRODUCT_SUFFIX.test(after) || OCCASIONAL.test(after) || /experience\s+(?:in\s+|with\s+)?$/iu.test(before) },
  { value: "remote", re: /^\s*remote\s*$|\bremote\s*[-–:(（]\s*(?:china|apac|asia|worldwide|anywhere|global|中国|亚太)/giu },
];
const TITLE_REMOTE = /[（([]\s*remote\b[^)）\]]{0,40}[)）\]]|(?:^|[-–|·,，]\s*)remote(?=\s*(?:[-–,(（]|$))|[（(]\s*(?:远程|全远程)[^)）]{0,20}[)）]/iu;
const TITLE_HYBRID = /[（([]\s*(?:hybrid|混合办公)\b[^)）\]]{0,40}[)）\]]|(?:^|[-–|·,，]\s*)hybrid(?=\s*(?:[-–,(（]|$))/iu;
const TITLE_ONSITE = /[（([]\s*(?:on[- ]?site|in[- ]office|坐班)\s*[)）\]]/iu;

const ENGLISH_RULES: Array<Rule<EnglishSignal>> = [
  { value: "working-env", re: /英(?:语|文)(?:可以|可|能)?(?:作为|用作|为)(?:日常)?(?:的)?工作语言|工作语言\s*(?:为|是|[:：])?\s*英(?:语|文)|英(?:语|文)(?:的)?工作环境|全英(?:语|文)(?:工作)?环境|英(?:语|文)口语|口语(?:流利|熟练)|流利的英(?:语|文)|英(?:语|文)(?:非常|十分)?(?:流利|流畅)|英(?:语|文)(?:听说|沟通|交流|会话)(?:读写)?(?:能力)?|(?:用|使用|以)英(?:语|文)(?:与|和|进行|作为)?[^，,。]{0,12}(?:沟通|交流|汇报|会议|工作)/gu },
  { value: "working-env", re: /(?:与|和|同)(?:海外|国外|全球|国际|外籍|欧美|总部)(?:的)?(?:同事|团队|总部|经理|主管|研发|工程师|领导)(?:进行)?(?:日常)?(?:的)?(?:英(?:语|文))?(?:沟通|交流|协作|合作|对接)|(?:向|汇报给)(?:海外|国外|全球|外籍|总部|国际)(?:的)?(?:经理|主管|老板|领导|总部|团队)(?:汇报)?|外籍(?:同事|主管|经理|领导)/gu },
  { value: "working-env", re: /\benglish\s+(?:is|as)\s+(?:the\s+|our\s+)?(?:working|business|company|official|primary)\s+language\b|\bworking\s+language\s+(?:is\s+)?english\b|\bfluen(?:t|cy)\s+(?:in\s+)?(?:spoken\s+|verbal\s+|oral\s+)?english\b|\b(?:excellent|strong|good|professional|business)[- ](?:level\s+)?(?:spoken\s+|verbal\s+|oral\s+)english(?:\s+(?:communication|speaking|skills?))?\b|\b(?:excellent|strong|good|professional)\s+english\s+(?:communication|speaking|verbal)\b|\benglish[- ]speaking\s+(?:environment|team|workplace)\b|\b(?:spoken|verbal|oral)\s+english\b|\bbusiness\s+english\b/giu },
  { value: "working-env", re: /\b(?:communicat(?:e|ing)|collaborat(?:e|ing)|work(?:ing)?)\s+(?:daily\s+|closely\s+|directly\s+|regularly\s+)?with\s+(?:our\s+|the\s+)?(?:global|international|overseas|us|u\.s\.|european|worldwide|cross-regional|headquarters?|hq)[- ]?(?:based\s+)?(?:teams?|colleagues|stakeholders|headquarters|hq|engineers|counterparts)\b|\breport(?:ing|s)?\s+(?:directly\s+)?to\s+(?:a\s+|the\s+|our\s+)?(?:global|overseas|regional|us|apac|emea|international|hq|headquarters)[- ]?(?:based\s+)?(?:manager|head|director|lead|team|leadership)\b/giu },
  { value: "reading-writing", re: /英(?:语|文)(?:的)?(?:读写|阅读|书写|文档|资料|技术文档|文献)|(?:阅读|读懂|看懂|撰写|编写)(?:英(?:语|文))(?:技术)?(?:文档|资料|文献)?|\bCET[- ]?[46]\b|(?:大学)?英语[四六]级|\bread(?:ing)?\s+(?:and\s+(?:write|writing)\s+)?(?:technical\s+)?english\s+(?:documents?|documentation|materials?|literature)\b|\benglish\s+(?:reading|writing|written)\b|\bwritten\s+english\b|\b(?:read|write|understand)\s+(?:technical\s+)?(?:documentation|documents|materials)\s+in\s+english\b/giu },
];
const ENGLISH_PREFERENCE = /\b(?:a\s+plus|plus|preferred|nice\s+to\s+have|bonus|advantage|desirable|beneficial)\b|优先|加分|者佳|更佳|择优/iu;

const TITLE_SUPPORT = /售前|售后|技术支持|客户支持|客户成功|客服|\bFAE\b|现场应用工程师|实施(?:工程师|顾问)|\b(?:technical|customer|product|application|it)\s+support\b|\bsupport\s+(?:engineer|specialist|analyst)\b|\bpre[- ]?sales\b|\bpost[- ]?sales\b|\bsolutions?\s+(?:engineer|architect|consultant)\b|\bfield\s+applications?\s+engineer\b|\bcustomer\s+success\b|\bservice\s+desk\b|\bhelp\s*desk\b/iu;
const TITLE_SALES = /销售|大客户|客户经理|渠道(?:经理|销售)|商务拓展|业务拓展|\bBD\b|区域经理|\b(?:sales|account\s+(?:manager|executive|director)|business\s+development|key\s+account|territory\s+manager|regional\s+(?:sales|manager)|channel\s+(?:manager|sales))\b/iu;
const TITLE_RND = /研发中心|研究院|\bR\s*&\s*D\s+(?:center|centre)\b/iu;
const TEAM_RULES: Array<Rule<TeamRoleSignal>> = [
  { value: "rnd-center", re: /研发中心|研究院|创新中心|研发基地|\bR\s*&\s*D\s+(?:center|centre|hub|site|lab|facility|base)\b|\b(?:research\s+and\s+development|global\s+engineering|engineering|innovation|software\s+development)\s+(?:center|centre|hub)\b/giu },
  { value: "global-support", re: /共享服务中心|全球(?:技术)?支持中心|客户支持中心|\bglobal\s+(?:support|service|shared\s+services?|delivery)\s+(?:center|centre|hub|team)\b|\bshared\s+services?\s+(?:center|centre)\b/giu },
  { value: "regional-sales", re: /负责[^，,。]{0,8}(?:区域|大区|片区|华[东南北中西]|省内|全国)[^，,。]{0,4}(?:销售|市场开拓|业务拓展|客户开发)|\b(?:responsible\s+for|own|drive|grow)\s+(?:the\s+)?(?:sales|revenue|business)\s+(?:in|across|for)\s+(?:the\s+)?(?:greater\s+china|china|apac|east\s+china|south\s+china|north\s+china|region|territory)\b/giu },
];

function quoteFor(sentence: string, start: number, end: number): string {
  const trimmed = sentence.trim();
  if (trimmed.length <= FOREIGN_SIGNAL_LIMITS.quoteLength) return trimmed;
  const from = Math.max(0, Math.min(start, Math.max(start - 80, end - FOREIGN_SIGNAL_LIMITS.quoteLength)));
  return sentence.slice(from, from + FOREIGN_SIGNAL_LIMITS.quoteLength).trim();
}

function commaScope(sentence: string, start: number): string {
  const head = sentence.slice(Math.max(0, start - 60), start);
  const cut = Math.max(head.lastIndexOf("，"), head.lastIndexOf(","), head.lastIndexOf("、"), head.lastIndexOf("："), head.lastIndexOf(":"));
  return cut >= 0 ? head.slice(cut + 1) : head;
}

function scan<T extends string>(sentence: string, rules: ReadonlyArray<Rule<T>>, found: Map<T, string>, clientService?: boolean, productSubjectGuard?: boolean): void {
  for (const rule of rules) {
    if (found.has(rule.value)) continue;
    if (clientService && !rule.clientSafe) continue;
    rule.re.lastIndex = 0;
    for (const hit of sentence.matchAll(rule.re)) {
      const start = hit.index!;
      const end = start + hit[0].length;
      const before = commaScope(sentence, start);
      const after = sentence.slice(end, end + 60);
      if (!rule.selfNegating && (ZH_NEGATION.test(before) || EN_NEGATION.test(before))) continue;
      if (SUFFIX_NEGATION.test(after)) continue;
      if (productSubjectGuard && PRODUCT_SUBJECT.test(before)) continue;
      if (rule.skip?.({ sentence, start, end, before, after })) continue;
      found.set(rule.value, quoteFor(sentence, start, end));
      break;
    }
  }
}

function firstSentenceMatch(text: string, re: RegExp): { sentence: string; start: number; end: number } | undefined {
  const match = re.exec(text);
  return match ? { sentence: text, start: match.index, end: match.index + match[0].length } : undefined;
}

/** Deterministic, evidence-quoted extraction. Unknown signals are omitted. */
export function extractForeignDecisionSignals(input: { title: string; description: string }): ForeignDecisionSignals {
  const title = (input.title ?? "").slice(0, 1_000);
  const description = (input.description ?? "").slice(0, FOREIGN_SIGNAL_LIMITS.textLength);
  const signals: ForeignDecisionSignals = {};
  const employment = new Map<EmploymentSignal, string>();
  const arrangement = new Map<WorkArrangementSignal, string>();
  const english = new Map<EnglishSignal, string>();
  const titleTeam = new Map<TeamRoleSignal, string>();
  const team = new Map<TeamRoleSignal, string>();
  let officeDays: { days?: number; quote: string } | undefined;
  let remoteDays: { days?: number; quote: string } | undefined;

  // Title: short, role-defining labels such as "Java 开发（外包）" or "Engineer (Remote - China)".
  const cleanTitle = title.trim();
  if (cleanTitle && !UNCERTAIN.test(cleanTitle)) {
    const quote = quoteFor(cleanTitle, 0, 0);
    if (TITLE_CONTRACTOR.some(re => re.test(cleanTitle))) employment.set("contractor", quote);
    else {
      TITLE_CONTRACTOR_ZH.lastIndex = 0;
      for (const hit of cleanTitle.matchAll(TITLE_CONTRACTOR_ZH)) {
        const before = cleanTitle.slice(Math.max(0, hit.index! - 6), hit.index!);
        const after = cleanTitle.slice(hit.index! + hit[0].length);
        if (ZH_NEGATION.test(before) || TITLE_CONTRACTOR_ZH_SKIP_AFTER.test(after) || SUFFIX_NEGATION.test(after)) continue;
        employment.set("contractor", quote);
        break;
      }
    }
    if (TITLE_FTE.test(cleanTitle)) employment.set("fte", quote);
    if (TITLE_HYBRID.test(cleanTitle)) arrangement.set("hybrid", quote);
    else if (TITLE_REMOTE.test(cleanTitle)) arrangement.set("remote", quote);
    else if (TITLE_ONSITE.test(cleanTitle)) arrangement.set("on-site", quote);
    const support = firstSentenceMatch(cleanTitle, TITLE_SUPPORT);
    const sales = !support ? firstSentenceMatch(cleanTitle, TITLE_SALES) : undefined;
    const negatedRole = (match: { start: number; end: number } | undefined) => match && (ZH_NEGATION.test(cleanTitle.slice(Math.max(0, match.start - 6), match.start))
      || TITLE_TEAM_PRODUCT_AFTER.test(cleanTitle.slice(match.end)));
    if (support && !negatedRole(support)) titleTeam.set("global-support", quote);
    else if (sales && !negatedRole(sales)) titleTeam.set("regional-sales", quote);
    else if (TITLE_RND.test(cleanTitle)) titleTeam.set("rnd-center", quote);
  }

  const scanSentence = (sentence: string, isTitle: boolean) => {
    if (!sentence || sentence.length < 2 || UNCERTAIN.test(sentence)) return;
    if (EMPLOYMENT_QUICK.test(sentence)) scan(sentence, EMPLOYMENT_RULES, employment, CLIENT_SERVICE.test(sentence));
    if (ARRANGEMENT_QUICK.test(sentence)) {
      scan(sentence, ARRANGEMENT_RULES, arrangement, false, true);
      for (const rule of DAY_RULES) {
        if (rule.kind === "office" ? officeDays : remoteDays) continue;
        rule.re.lastIndex = 0;
        const hit = rule.re.exec(sentence);
        if (!hit) continue;
        const before = commaScope(sentence, hit.index);
        if (ZH_NEGATION.test(before) || EN_NEGATION.test(before) || PRODUCT_SUBJECT.test(before)) continue;
        const ranged = hit[2] !== undefined;
        const value = { ...(ranged ? {} : { days: parseDays(hit[1]) }), quote: quoteFor(sentence, hit.index, hit.index + hit[0].length) };
        if (rule.kind === "office") officeDays = value; else remoteDays = value;
      }
    }
    if (ENGLISH_QUICK.test(sentence) && !ENGLISH_PREFERENCE.test(sentence)) scan(sentence, ENGLISH_RULES, english);
    if (!isTitle && TEAM_QUICK.test(sentence)) scan(sentence, TEAM_RULES, team);
  };
  if (cleanTitle) scanSentence(cleanTitle, true);
  visitSentences(description, (sentence) => scanSentence(sentence, false));

  // Stronger signal wins: an explicitly outsourced role is not FTE, even if benefits mention 正式员工.
  const employmentValue = employment.has("contractor") ? "contractor" : employment.has("fte") ? "fte" : undefined;
  if (employmentValue) signals.employment = { value: employmentValue, quote: employment.get(employmentValue)! };

  const daysValue: WorkArrangementSignal | undefined = officeDays?.days === 5 || (officeDays?.days ?? 0) > 5 ? "on-site"
    : (remoteDays?.days ?? 0) >= 5 ? "remote" : officeDays || remoteDays ? "hybrid" : undefined;
  const arrangementValue: WorkArrangementSignal | undefined = arrangement.has("hybrid") ? "hybrid"
    : daysValue ?? (arrangement.has("remote") ? "remote" : arrangement.has("on-site") ? "on-site" : undefined);
  if (arrangementValue) {
    const quote = arrangement.get(arrangementValue) ?? (officeDays ?? remoteDays)!.quote;
    signals.workArrangement = { value: arrangementValue, quote };
    if (arrangementValue === "hybrid") {
      if (officeDays?.days !== undefined && officeDays.days < 5) signals.workArrangement.daysInOffice = officeDays.days;
      if (remoteDays?.days !== undefined && remoteDays.days < 5) signals.workArrangement.daysRemote = remoteDays.days;
    }
  }

  const englishValue = english.has("working-env") ? "working-env" : english.has("reading-writing") ? "reading-writing" : undefined;
  if (englishValue) signals.english = { value: englishValue, quote: english.get(englishValue)! };

  const teamOrder: TeamRoleSignal[] = ["global-support", "regional-sales", "rnd-center"];
  const titleValue = teamOrder.find(value => titleTeam.has(value));
  if (titleValue) signals.teamRole = { value: titleValue, quote: titleTeam.get(titleValue)! };
  else {
    const value = (["rnd-center", "global-support", "regional-sales"] as const).find(entry => team.has(entry));
    if (value) signals.teamRole = { value, quote: team.get(value)! };
  }
  return signals;
}

export function hasForeignDecisionSignals(signals: ForeignDecisionSignals | undefined): boolean {
  return Boolean(signals && (signals.employment || signals.workArrangement || signals.english || signals.teamRole));
}

/** Explicit remote-eligibility groups from structured remote fields only (never office locations). */
export type RemoteEligibilityGroup = "CN" | "APAC" | "GLOBAL";
const APAC_CODES = new Set(["HK", "MO", "TW", "SG", "JP", "KR", "AU", "NZ", "IN", "MY", "TH", "VN", "PH", "ID"]);
const REMOTE_CN = /(?:^|[^a-z])(?:cn|prc|china|mainland\s+china|greater\s+china|chinese\s+mainland|shanghai|beijing|shenzhen|guangzhou|hangzhou|suzhou|chengdu|nanjing|wuhan)(?:$|[^a-z])|中国|大陆|中华人民共和国|上海|北京|深圳|广州|杭州|苏州|成都|南京|武汉/u;
const REMOTE_APAC = /(?:^|[^a-z])(?:apac|apj|apjc|asia[\s-]?pacific|asia|east\s+asia|southeast\s+asia|anz|hong\s+kong|macau|macao|singapore|japan|korea|taiwan|australia|new\s+zealand|india|malaysia|thailand|vietnam|philippines|indonesia)(?:$|[^a-z])|亚太|亚洲|东南亚|香港|澳门|新加坡|日本|韩国|台湾|澳大利亚|印度/u;
const REMOTE_GLOBAL = /(?:^|[^a-z])(?:worldwide|anywhere|global(?:ly)?|international|any\s+location|all\s+countries)(?:$|[^a-z])|全球|不限地区|全世界/u;
export function remoteEligibilityGroups(
  job: { remoteEligibleRegions: readonly string[] },
  locations: ReadonlyArray<{ kind?: string; countryCode?: string; raw: string }>,
): Set<RemoteEligibilityGroup> {
  const groups = new Set<RemoteEligibilityGroup>();
  const texts: string[] = [...job.remoteEligibleRegions];
  for (const location of locations) {
    if (location.kind !== "remote-region") continue;
    if (location.countryCode === "CN") groups.add("CN");
    else if (location.countryCode && APAC_CODES.has(location.countryCode)) groups.add("APAC");
    texts.push(location.raw);
  }
  for (const raw of texts) {
    const text = raw.normalize("NFKC").toLowerCase().trim();
    if (!text) continue;
    if (REMOTE_CN.test(text)) groups.add("CN");
    if (REMOTE_APAC.test(text) || APAC_CODES.has(text.toUpperCase())) groups.add("APAC");
    if (REMOTE_GLOBAL.test(text)) groups.add("GLOBAL");
  }
  return groups;
}

export type ForeignSignalFilterInput = {
  employmentSignals?: readonly EmploymentSignalFilter[];
  workArrangementSignals?: readonly WorkArrangementSignal[];
  englishSignals?: readonly EnglishSignal[];
  teamRoleSignals?: readonly TeamRoleSignal[];
};

/** Evaluate signal filters consistently across reference and indexed queries. */
export function matchesForeignSignalFilters(
  signals: ForeignDecisionSignals,
  filters: ForeignSignalFilterInput,
): boolean {
  if (filters.employmentSignals?.length) {
    let excludeContractor = false;
    let hasPositive = false;
    let positiveMatched = false;
    for (const value of filters.employmentSignals) {
      if (value === "exclude-contractor") excludeContractor = true;
      else {
        hasPositive = true;
        if (signals.employment?.value === value) positiveMatched = true;
      }
    }
    if (excludeContractor && signals.employment?.value === "contractor") return false;
    if (hasPositive && !positiveMatched) return false;
  }
  if (filters.workArrangementSignals?.length) {
    const value = signals.workArrangement?.value;
    if (!value || !filters.workArrangementSignals.includes(value)) return false;
  }
  if (filters.englishSignals?.length) {
    const value = signals.english?.value;
    if (!value || !filters.englishSignals.includes(value)) return false;
  }
  if (filters.teamRoleSignals?.length) {
    const value = signals.teamRole?.value;
    if (!value || !filters.teamRoleSignals.includes(value)) return false;
  }
  return true;
}

export function matchesRemoteEligibleRegionGroups(
  job: { remoteEligibleRegions: readonly string[] },
  locations: ReadonlyArray<{ kind?: string; countryCode?: string; raw: string }>,
  groups: readonly RemoteEligibleRegionGroup[] | undefined,
): boolean {
  if (!groups?.length) return true;
  const eligible = remoteEligibilityGroups(job, locations);
  return groups.some((group) => group === "china-apac" && (eligible.has("CN") || eligible.has("APAC") || eligible.has("GLOBAL")));
}
