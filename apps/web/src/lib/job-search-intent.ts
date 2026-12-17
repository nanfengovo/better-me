import { z } from "zod";
import { JOB_SEARCH_PREVIEW_LIMITS, JobSearchRuleSchema, type JobSearchRule } from "@better-me/agent-contracts";
import type { LlmConfig } from "@better-me/core";
import { getChinaProvinces, getChinaCities } from "../components/atlas/china-regions";
import { defaultFreeChatTaskClient } from "../services/free-chat-task-client";
import { captureIdentityLease } from "./identity";
import { understandingModelRuntime, type UnderstandingRuntime } from "../services/understanding-client";

export type JobSearchIntent = { role: string; region: string; skills: string[]; rules: JobSearchRule[] };
export const JobSearchIntentSchema = z.object({
  role: z.string().trim().max(80), region: z.string().trim().max(80), skills: z.array(z.string().trim().min(1).max(64)).max(12),
  rules: z.array(JobSearchRuleSchema).max(JOB_SEARCH_PREVIEW_LIMITS.rules).refine(rules => new Set(rules.map(rule => rule.id)).size === rules.length),
}).strict();
export type JobSearchModelSelection = { runtime: UnderstandingRuntime; preferredRuntimeId?: string; workspaceKey: string; rootScopeKey?: string; assertSelected?: () => void };
type Options = { llmConfig?: LlmConfig; signal?: AbortSignal; model?: JobSearchModelSelection };
type Turn = { intent: JobSearchIntent; question?: string };

const requestLead = /^(?:(?:我想请你|我希望你|请你?|麻烦你?|能否|能不能|可不可以|可以|帮我|替我|给我|帮忙|先|再|直接|通过对话|按(?:以下|上述|这些|我的)条件)\s*)+/;
const requestVerb = /^(?:寻找|查询|查找|采集|收集|推荐|看看|找|搜)(?!到|过|了|不到)/;
const englishSearch = /^(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:help\s+me\s+)?(?:find|search(?:\s+for)?|look\s+for)\s+(?:.{1,50}\s+)?(?:jobs?|openings?|vacanc(?:y|ies))\b/i;
const work = /岗位|职位|工作机会|工作|招聘|职缺|机会|工程师|开发|研发|设计师|经理|研究员|分析师|架构师|实习|运营|财务|护士|教师|电工|顾问|项目管理|数据分析|后端|前端|产品|律师|设计|总监|程序员|架构|编辑|销售|采购|会计|医师|技术员|秘书|翻译|机械|文员|治疗师|技师|厨师|[A-Za-z]+\s+(?:engineer|developer|manager|designer)/i;
const advice = /怎么|如何|教程|策略|技巧|历程|经验分享|功能设计|可行性|建议我|帮我(?:改|写|润色|优化)|(?:准备|修改|优化|定制|撰写|润色|检查|分析)(?:.{0,10})(?:简历|自我介绍|求职信|面试)|(?:简历|自我介绍|求职信|面试).{0,12}(?:修改|优化|准备|写|润色|分析|合适吗)|(?:简历|求职信)模板|(?:用于|用来|练习|准备)面试|岗位.{0,4}(?:关键词|职责).{0,8}(?:分析|拆解)/;

export function isJobSearchRequest(text: string): boolean {
  const clean = text.normalize("NFKC").trim();
  // A copied clarification answer includes the Agent's original question text.
  if (/^(?:以下是我的澄清回答|Here are my clarification answers)[ \t]*:[ \t]*\r?\n[ \t]*\d+\.\s/i.test(clean)) return false;
  const materialReview = /(?:看看|评估|分析|审阅|检查|读读).{0,20}(?:简历|履历|经历|作品集)|(?:简历|履历|工作经历).{0,16}(?:怎样|怎么样|写得|合理吗)|岗位(?:采集|搜索)(?:的)?(?:技术|原理|接口|模块)/.test(clean);
  if (!clean || materialReview || advice.test(clean) || /(?:别|不用|不要|先不|暂停|停止).{0,5}(?:找工作|搜岗位|找岗位|采集)/.test(clean)) return false;
  // Only a request can change workspaces. A status update or copied question may
  // mention the same search verb and role anywhere in the user's answer.
  return clean.split(/[,。;!?\n]+|\.(?=\s)/).some(part => {
    const clause = part.trim();
    if (englishSearch.test(clause)) return true;
    const action = clause.replace(requestLead, "").replace(/^(?:我想|想)?先?(?:聊聊|讨论一下|聊一下)/, "");
    if (/^(?:拟|起草|构建|制定|整理|梳理|定制|确定).{0,48}(?:需求|意向|条件|方向|草案)/.test(action)) {
      // The role may follow the drafting request in the next clause.
      return /岗位|职位|求职|找岗|找工作|工程师|开发|研发|运营|设计师|经理|分析师/.test(clean);
    }
    if (/^(?:开始|启动|打开)?(?:(?:岗位|职位)(?:采集|搜索|发现)|找岗|搜岗|寻岗)(?:吧|一下)?$/.test(action)) return true;
    if (action === clause && /(?:吗|了|没|没有)$/.test(action)) return false;
    return requestVerb.test(action) && work.test(action);
  });
}

const locationNames = [...new Set(["新加坡", "东京", "大阪", "首尔", "伦敦", "柏林", "纽约", "多伦多", "温哥华", "悉尼", "旧金山", "西雅图", ...getChinaProvinces().flatMap(province => [
  province.name.replace(/(?:特别行政区|省|市)$/, ""),
  ...getChinaCities(province.code).filter(city => !city.isGrouping).map(city => city.name.replace(/市$/, "")),
])])].sort((a, b) => b.length - a.length);
const modeBefore = /^(?:(?:我|希望|最好|请|这次|这回|本次|只|也|先|的)\s*)*(不要|不想要|不想做|不考虑|不接受|不想|不需要|不能接受|不能|拒绝|排除|避免|不看|必须(?:要|是|有)?|务必|只要|只看|只考虑|要求|优先(?:考虑)?|偏好|首选|倾向(?:于)?|想要|希望)(.+)$/;
const modeAfter = /^(.+?)(?:的)?(优先|最好|为佳|为主|是硬条件|是必须的|必须有|不要|不考虑|不接受)$/;
const personal = /我|本人|我叫|姓|介绍的|推荐的|朋友|同学|同事|现居|家住|电话|手机|邮箱|联系|地址|住址|住在|年薪|月薪|毕业|经验|之前|以前|过去|曾经|\bhttps?\b|www\.|@|(?:\d[\s()-]*){7}/i;
const safeTerm = (term: string) => !!term && term.length <= 44 && /^[\p{L}\p{N}\s+#.·/-]+$/u.test(term)
  && !personal.test(term) && !/[。！？]|(?:想找|想从|转行|工作了|帮忙|帮我|可以|能不能|希望|有点|因为|负责|然后|正在|最好|尽量|必须|不要|优先|此外|但是|工作过|做过|擅长|熟悉|擅用)/.test(term);
const normalize = (s: string) => s.normalize("NFKC").trim().replace(/\s+/g, " ");
const equal = (a: string, b: string) => normalize(a).toLowerCase() === normalize(b).toLowerCase();
const modeFor = (cue: string): JobSearchRule["mode"] =>
  /^(?:不|拒绝|排除|避免)/.test(cue) ? "exclude" : /优先|偏好|首选|倾向|想要|为佳|最好|希望|为主/.test(cue) ? "prefer" : "require";

type Terms = { label: string; match: string[]; exempt: string[] };
const terms: Terms[] = [
  { label: "长期驻场", match: ["长期驻场", "长期驻点", "长期派驻", "长期驻客户现场"], exempt: ["无需长期驻场", "不需要长期驻场", "无长期驻场", "不用长期驻场"] },
  { label: "驻场", match: ["驻场", "驻点", "派驻客户现场"], exempt: ["无需驻场", "不驻场", "非驻场", "不用驻场"] },
  { label: "少出差", match: ["少出差", "偶尔出差", "低频出差", "无需出差", "无出差", "不出差", "occasional travel", "no travel"], exempt: ["频繁出差", "经常出差", "长期出差", "frequent travel"] },
  { label: "无需出差", match: ["无需出差", "不需要出差", "无出差", "不出差", "no travel"], exempt: ["频繁出差", "要求出差", "偶尔出差", "frequent travel"] },
  { label: "外包", match: ["外包", "人力外派"], exempt: ["非外包", "不是外包", "不属于外包"] },
  { label: "外企", match: ["外企", "外资企业", "外商独资", "外资公司"], exempt: ["非外企", "非外资", "民营企业", "国有企业"] },
  { label: "自研产品", match: ["自研产品", "自有产品", "自主产品研发", "自主研发产品", "内部产品研发", "做自己的产品", "能自己做产品的团队", "in-house product"], exempt: ["非自研产品", "无自有产品"] },
  { label: "双休", match: ["双休", "周末双休"], exempt: ["单休", "大小周", "非双休"] },
  { label: "远程", match: ["远程办公", "远程工作", "全远程", "fully remote"], exempt: ["不支持远程", "不可远程", "不接受远程"] },
];
const zeroTravel = /^(?:(?:绝(?:对)?|坚决|完全|一律)?(?:不(?:能|需要|用|接受|允许|要)?(?:有)?|无(?:需|须)?|没有|不能有|严禁)(?:任何)?出差|[零0]出差|(?:任何)?出差(?:都)?(?:不接受|零容忍))$/;
const topicFor = (value: string) => value.replace(/^(?:接受|从事|做|看|有|是)\s*/, "").replace(/^[「“"](.+)[」”"]$/, "$1").replace(/(?:的)?(?:岗位|职位)$/, "").trim();
function vocabulary(topic: string): Terms {
  if (zeroTravel.test(topic)) return terms.find(term => term.label === "无需出差")!;
  const found = terms.find(t => equal(t.label, topic)) ?? terms.find(t => t.match.some(word => equal(word, topic)));
  return found ?? { label: topic, match: [topic], exempt: [`非${topic}`, `无${topic}`, `不需要${topic}`] };
}
function ruleId(label: string): string {
  let hash = 2166136261;
  for (const c of normalize(label).toLowerCase()) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return "r-" + (hash >>> 0).toString(36);
}
function putRule(intent: JobSearchIntent, topic: string, mode: JobSearchRule["mode"]): void {
  const keywords = vocabulary(topic);
  const existing = intent.rules.find(rule => equal(rule.label, keywords.label) || rule.match.some(alias => equal(alias, topic)));
  const rule = { ...keywords, mode, id: existing?.id ?? ruleId(keywords.label) };
  intent.rules = [...intent.rules.filter(other => other.id !== rule.id), rule];
}
function matchingRule(intent: JobSearchIntent, topic: string) {
  const label = vocabulary(topic).label;
  const exact = intent.rules.find(rule => equal(rule.label, label) || rule.match.some(alias => equal(alias, topic)));
  if (exact) return exact;
  const related = intent.rules.filter(rule => rule.label.includes(topic) || topic.includes(rule.label));
  return related.length === 1 ? related[0] : undefined;
}

const background = /^(?:我)?(?:之前|以前|过去|原来|曾经|目前(?:是|做|负责)|现在(?:是|做|负责)|一直(?:做|在)|熟悉|擅长|做过|有.{0,5}年)/;
const threshold = /薪(?:资|酬|水)|工资|通勤|公里|分钟|半小时|不少于|不多于|至多|至少|不低于|不超过|超过|上限|下限|[>=≤≥<>]|\d+\s*[%万块KkWw]/;
const upperOrLowerBound = /(?:[\d零〇一二两三四五六七八九十百千万亿半%](?:\s*(?:个?月|个?工作日|年|周|天|日|小时|分钟|秒|公里|千米|米|元|块|周?岁|次|成|[kw]))?|(?:中专|高中|大专|专科|本科|学士|硕士|研究生|博士)(?:学历|学位)?)\s*(?:及|或)?\s*以[上下]/i;
const hasThreshold = (clause: string) => threshold.test(clause) || upperOrLowerBound.test(clause);
const split = (text: string) => normalize(text).split(/[,，。;；！？!?\n]+|(?:但是|不过|另外|同时|而且|并且|但(?=[\u4e00-\u9fff]))/).map(s => s.trim()).filter(Boolean);
const operationWords = /(?:麻烦|请|帮我|先|再|就|直接|马上|按这个|按此|开始|去|试|小范围|试着|找找|找|搜一搜|搜搜|搜索|搜|采集|试采|看看|看|查|一轮|一下|一批|机会|岗位|职位|工作|工作机会|有哪些|有没有|吧|了|即可|都行|谢谢)\s*/g;
const operationOnly = (s: string) => !s.replace(operationWords, "").trim() || /^(?:先|再)?(?:看看|看下|重新核对|重排)(?:原批次|本批|这批|会多出哪些|会增加哪些|有哪些变化|现有结果)$/.test(s);
const skillList = (s: string) => s.split(/\s*[,，、/和与]\s*/).map(s => s.trim()).filter(Boolean);
function resolveRole(value: string): string | undefined {
  const role = value.trim().replace(/^(?:的|做|看|一个|一份|一批|一些|一下|有关|关于)\s*/, "")
    .replace(/(?:相关的?|方向的?|这类的?|类的?|的)?(?:工作机会|岗位|职位|工作|机会|招聘|岗)(?:有哪些|有哪些机会|吧|吗|呢)?$/, "")
    .replace(/(?:相关|方向|这类)$/, "").trim();
  if (!safeTerm(role) || role.length > 32 || /(?:条件|需求|有没有|信息|采集|推荐|符合|适合|相关的|这里|这些|那种|哪些|帮人|朋友|帮我|和|或|以及|只|不想|排除|要求|怎样|目前在|现在在|任职|公司|姓名|叫|有.{0,4}年|少出差|出差|驻场|外包|外企|周休|双休|远程办公)/.test(role)) return;
  return role;
}

function localTurn(text: string, original?: JobSearchIntent) {
  const intent: JobSearchIntent = original ? { ...original, skills: [...original.skills], rules: [...original.rules] } : { role: "", region: "", skills: [], rules: [] };
  const unresolved: string[] = [];
  // Split joined requests at explicit conditions, including a condition after the role without punctuation.
  const separated = text
    .replace(/(?:先|请|帮我|替我|给我|一起|我们|想|我想|希望|能不能|可以|\s)*(?:拟定|拟|起草|构建|制定|整理|梳理|确定)(?:一下|一份|一版|一个|个)?\s*([^,，。；;！？!?]{0,48}?)(?:的)?(?:岗位需求|求职意向|岗位意向|找岗条件|需求草案|需求|意向|草案)/g, "$1，")
    .replace(/(岗位|职位|工程师|开发|设计师|经理|分析师|运营|研发)(?=\s*(?:必须|不要|不接受|优先|偏好|排除|希望))/g, "$1，")
    .replace(/(?:想转(?:到|做|向)?|想做|想找|现在想找)/g, (match, offset: number) => offset && /(?:以前|之前|我(?:在|是|从|做)|目前|曾经)/.test(text.slice(0, offset)) ? "，" + match : match);
  const regions = new Set<string>();
  let currentCity: string | undefined;
  for (let clause of split(separated)) {
    clause = clause.replace(/^(?:嗯|好的|那就|那|好吧|请问|这次|这回|本次|其实|我只|我也|我)(?=[\u4e00-\u9fff])/, c => c === "我只" ? "只" : "");
    if (!clause || operationOnly(clause)) continue;
    clause = clause.replace(/^(?:希望|想要|打算)(?=找|搜|采集|转)/, "");
    if (/^(?:我叫|叫|姓|电话|手机号?|邮箱|联系[方式我]|住址|家庭住址|个人资料)/.test(clause) && !/必须|不要|排除/.test(clause)) continue;
    const currentLocation = clause.match(/^(?:现在|目前|原先)?在(.{2,10}?)(?:市)?(?:做|工作|从事|任职)/);
    if (currentLocation && locationNames.includes(currentLocation[1]!)) {
      currentCity = currentLocation[1];
      continue;
    }
    clause = clause.replace(/^(?:想|准备|计划)?从.{1,40}?(?:转行|转型|转)(?:到|至|做|向|为|成)?\s*(.+)$/, "目标岗位是$1");
    if (background.test(clause) || /^(?:在.{1,20}(?:工作过|做过|任职)|从.{1,30}(?:出身|转行)$|有.{0,20}经验)/.test(clause)) continue;

    if (/^(?:城市|地区|地点|工作地)(?:放宽|不作要求|不限|不限制)|^全国(?:都行|均可|都可以|不限)?$/.test(clause)) { intent.region = ""; continue; }
    if (/^(?:技术栈|编程语言|技术|语言|技能)(?:(?:可以|都|也)?(?:放宽|不限|不限制|都行|无所谓))$/.test(clause)) {
      intent.rules = intent.rules.filter(rule => !intent.skills.some(skill => equal(skill, rule.label))
        && !/^(?:c#|c\+\+|java|python|typescript|javascript|go|rust|ruby|swift|php|scala|kotlin|\.net)$/i.test(rule.label));
      intent.skills = [];
      continue;
    }
    const skills = clause.match(/^(?:技能|技术栈|语言|技术关键词)\s*(?:改为|换成|改成|为|用|是|[:：])\s*(.+)$/);
    if (skills) {
      const words = skillList(skills[1]!);
      if (words.length && words.length <= 12 && words.every(safeTerm)) intent.skills = [...new Set(words)];
      else unresolved.push(clause);
      continue;
    }
    const occasionalOnsite = /^(?:能|可以|能够)?(?:接受)?(?:偶尔|偶发|短期)(?:去客户那里|去客户现场|驻场|驻点)(?:也行|也可以|可以接受|可以|能接受)?$/.test(clause);
    if (occasionalOnsite) {
      const broad = intent.rules.find(rule => rule.mode === "exclude" && rule.label === "驻场");
      if (broad) {
        intent.rules = intent.rules.filter(rule => rule.id !== broad.id);
        putRule(intent, "长期驻场", "exclude");
      }
      intent.rules = intent.rules.map(rule => rule.mode === "exclude" && rule.label === "长期驻场"
        ? { ...rule, exempt: [...new Set([...rule.exempt, "偶尔驻场", "短期驻场"])] } : rule);
      continue;
    }
    const occasional = /^(?:可以|能够|能)?(?:接受)?(偶尔|少量|低频)出差(?:也行|也可以|可以接受|可以|能接受)?$/.test(clause);
    if (occasional) {
      intent.rules = intent.rules.filter(rule => rule.label !== "无需出差");
      putRule(intent, "少出差", "prefer");
      continue;
    }
    const change = clause.match(/^(?:把|将)?(.+?)(?:从(?:必须|优先|排除))?(?:改为|改成|调整为|放宽为)(必须|优先|排除|偏好)$/);
    if (change) {
      const rule = matchingRule(intent, topicFor(change[1]!));
      if (rule) intent.rules = intent.rules.map(other => other.id === rule.id ? { ...rule, mode: modeFor(change[2]!) } : other);
      else unresolved.push(clause);
      continue;
    }
    const remove = clause.match(/^(?:取消|去掉|删除|移除|放宽|不再(?:要求|排除|限制|需要)|不用再?(?:排除|要求|限制))\s*(?:对)?(.+?)(?:这个条件|的?要求|的?限制|的?条件)?$/)
      ?? clause.match(/^(?:现在)?可以接受(.+)$/)
      ?? clause.match(/^(.+?)(?:也可以(?:接受)?|可以接受|也行|不(?:再)?限制|不作要求|不限|无所谓)(?:了)?$/);
    if (remove) {
      const topic = topicFor(remove[1]!.replace(/^(?:必须|优先|排除)/, ""));
      const rule = matchingRule(intent, topic);
      if (rule) intent.rules = intent.rules.filter(other => other.id !== rule.id);
      else if (!safeTerm(topic) || intent.rules.length) unresolved.push(clause);
      continue;
    }
    // Thresholds and alternatives need evidence that literal JD-term matching cannot validate.
    if (hasThreshold(clause) || /要么|除非|[或且]|如果|除.{1,16}以外|至少其一/.test(clause)) { unresolved.push(clause); continue; }

    const cities = locationNames.filter(name => name.length >= 2 && clause.includes(name));
    const directRegion = clause.match(/^(?:工作地(?:点)?|城市|地区|地点)(?:改为|换成|改成|是|为|[:：])\s*([\p{L} -]{2,24})$/u);
    if (!cities.length && directRegion && safeTerm(directRegion[1]!) && !/或|和|以及|不限/.test(directRegion[1]!)) { regions.add(directRegion[1]!); continue; }
    const city = cities[0];
    if (cities.length > 1 && cities.some(name => !city!.includes(name))) { unresolved.push(clause); continue; }
    if (city) {
      const pos = clause.indexOf(city);
      if (/(?:不要|排除|不在|不去|不考虑|除了)\s*$/.test(clause.slice(0, pos))) { unresolved.push(clause); continue; }
      regions.add(city);
      clause = (clause.slice(0, pos).replace(/(?:在|去|只看|城市(?:改为|换成|改成|是)?|地区(?:改为|换成|改成|是)?|地点(?:改为|换成|改成|是)?|改到|换到|改为|改成|换成)\s*$/, "") + clause.slice(pos + city.length).replace(/^市?\s*的?\s*/, "")).trim();
      if (!clause || /^(?:想|只|地[区点]|城市|都行|工作|求职|的|看|只在|只想|做过?.{1,16})$/.test(clause) || operationOnly(clause)) continue;
    }

    // A company or work arrangement explicitly named inside a target phrase is a condition.
    clause = clause.replace(/(找|搜|采集|搜索|看)(外企|外资企业|双休|远程办公)的?(?=.{1,26}(?:岗位|职位|工程师|开发|研发|经理|设计师))/, (_, verb: string, topic: string) => {
      putRule(intent, topic, "require");
      return verb;
    });
    if (zeroTravel.test(clause)) { putRule(intent, "无需出差", "require"); continue; }
    const parsed = clause.match(modeBefore);
    const trailing = clause.match(modeAfter);
    const cue = parsed?.[1] ?? trailing?.[2];
    let topic = topicFor(parsed?.[2] ?? trailing?.[1] ?? clause);
    const known = terms.find(term => [term.label, ...term.match].includes(topic));
    if (cue || known) {
      let mode = cue ? modeFor(cue) : "prefer" as const;
      if (topic === "出差" && mode === "exclude") { topic = "无需出差"; mode = "require"; }
      if (safeTerm(topic) && !/(?:想找|转做|采集|搜索|一轮|和|并|需要|不能|限制)/.test(topic)) putRule(intent, topic, mode);
      else unresolved.push(clause);
      continue;
    }

    const activity = /^(?:最?喜欢|最?想|更想|想继续|偏爱)?(写代码做产品|做软件开发|分析数据|协调项目)$/.exec(clause);
    if (activity) {
      intent.role = activity[1] === "分析数据" ? "数据分析" : activity[1] === "协调项目" ? "项目管理" : "软件开发";
      continue;
    }
    const target = clause.match(/(?:想转(?:行(?:去|做)?|型(?:到|做)?|向|到|做|为)?|转行(?:去|做)?|转(?:去|做|向|到|为)|^转|想做|目标(?:方向|岗位|职位)?(?:改为|改成|换成|是|为|[:：])?|(?:方向|岗位|职位|职业)\s*(?:改为|改成|换成|改看|换到)|改找|改搜|换成|改成|改看|(?:帮我|给我|替我|想|先|请)?(?:寻找|查询|查找|采集|搜索|找找|找一下|找|搜一下|搜|看看))\s*(.+)$/);
    if (target && /^(?:(?:符合(?:这些)?条件|合适|适合我|相关)的?)?(?:岗位|职位|工作|机会)$/.test(target[1]!.trim())) continue;
    const value = target?.[1] ?? clause;
    const role = resolveRole(value);
    if (role && (work.test(role) && !/^(?:每|以前|曾|在.{1,20}(?:做|工作)|做过)/.test(value)
      || (target || /(?:岗位|职位)$/.test(value)) && (/^[A-Za-z][A-Za-z0-9 #+./-]{0,30}$/.test(role) || /目标|方向|岗位|职位|转行/.test(clause)))) intent.role = role;
    else unresolved.push(clause);
  }
  if (!regions.size && !intent.region && currentCity) intent.region = currentCity;
  if (regions.size === 1) intent.region = [...regions][0]!;
  if (regions.size > 1) unresolved.push([...regions].join("或"));
  return { intent, unresolved };
}

const patchSchema = z.object({
  edits: z.array(z.object({
    index: z.number().int().nonnegative(), op: z.enum(["role", "region", "skill", "require", "exclude", "prefer", "remove", "ask"]),
    term: z.string().trim().max(80),
  }).strict()).max(24),
}).strict();
function followUp(unresolved: string[], intent: JobSearchIntent): string | undefined {
  const clause = unresolved[0];
  if (clause) {
    const excerpt = clause.length > 64 ? clause.slice(0, 64) + "…" : clause;
    if (hasThreshold(clause)) return `「${excerpt}」涉及数值门槛，目前无法按岗位原文可靠比较。可以先保留这项要求暂停采集，或明确改成可由 JD 核实的关键词。你想怎么处理？`;
    return `我还没能准确处理「${excerpt}」。你希望它怎样影响找岗结果？可以说说要找哪种工作，或举一个应该留下或排除的岗位例子。`;
  }
  return intent.role || intent.skills.length ? undefined : "你想先看哪类岗位？可以直接告诉我岗位名称或想做的工作。";
}

function applyModelEdits(draft: JobSearchIntent, unknown: string[], content: string) {
  const json = content.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
  const { edits } = patchSchema.parse(JSON.parse(json));
  if (edits.length !== unknown.length || new Set(edits.map(edit => edit.index)).size !== unknown.length) throw new Error("片段未完整覆盖");
  const intent = { ...draft, skills: [...draft.skills], rules: [...draft.rules] }, remaining: string[] = [];
  for (const { index, op, term } of edits) {
    const source = unknown[index];
    if (!source) throw new Error("片段不在本轮范围");
    if (op === "ask" || hasThreshold(source) || /要么|除非|如果|或者|或是/.test(source)) { remaining.push(source); continue; }
    if (!safeTerm(term) || !normalize(source).toLowerCase().includes(normalize(term).toLowerCase())) throw new Error("搜索词无法对应用户本轮原话");
    const hard = /必须|一定|至少|底线|仅限|只考虑|务必/.test(source);
    const reject = /排除|拒绝|不要|不接受|不考虑|不想|不能/.test(source);
    if ((hard && op !== "require" || reject && op !== "exclude") && op !== "remove") { remaining.push(source); continue; }
    switch (op) {
      case "role":
        if (resolveRole(term) !== term || !work.test(term) && !/职业|岗位|方向|转行/.test(source)) remaining.push(source);
        else intent.role = term;
        break;
      case "region":
        if (term.length > 24 || !/地区|城市|地点|工作地|去|在|搬到/.test(source)) remaining.push(source);
        else intent.region = term;
        break;
      case "skill":
        if (!/技能|技术|语言|关键词/.test(source)) remaining.push(source);
        else if (!intent.skills.some(skill => equal(skill, term))) intent.skills.push(term);
        break;
      case "remove": {
        const rule = matchingRule(intent, term);
        if (!rule || !/取消|去掉|删除|放宽|也可以|不再|不限|无需限制|不限制|不用/.test(source)) remaining.push(source);
        else intent.rules = intent.rules.filter(other => other.id !== rule.id);
        break;
      }
      default: putRule(intent, term, op);
    }
  }
  return { intent, unresolved: remaining };
}

async function modelEdits(selection: JobSearchModelSelection, intent: JobSearchIntent, unknown: string[], signal?: AbortSignal) {
  const prompt = [
    "你正在协助整理用户本次找岗意向。在回复正文中仅返回 JSON，不执行搜索。现有意向只作上下文。逐条处理未解释的片段，每个下标只给一项增量，不替换整个意向。",
    '格式 {"edits":[{"index":0,"op":"require","term":"双休"}]}。op 只允许 role（目标岗位）、region（目标城市）、skill（搜索技术词）、require、exclude、prefer、remove（明确放宽或删除既有规则）、ask（需要澄清，term 留空）。',
    "term 必须逐字出现在该片段，是简短的公开岗位词或筛选主题；不要将背景经历、姓名、联系方式、完整句子或上一份工作用作检索词。阈值、逻辑组合、歧义、无法靠岗位文字判断或一段需多个增量时用 ask。不能把硬条件降为偏好。",
    JSON.stringify({ current: intent, fragments: unknown }),
  ].join("\n");
  const content = await requestJobSearchModelReply(prompt, selection, signal);
  return applyModelEdits(intent, unknown, content);
}

/** Shared Host transport for one authorized turn. An identical request can reconcile its original task. */
export async function requestJobSearchModelReply(prompt: string, selection: JobSearchModelSelection, signal?: AbortSignal, responseContract?: "job_search_comparison_v1" | "employer_discovery_v1"): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([responseContract ?? "free_chat", prompt])));
  const id = "job-search-" + Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  selection.assertSelected?.(); signal?.throwIfAborted();
  const owner = responseContract === "employer_discovery_v1" && signal ? captureIdentityLease() : undefined;
  let pending: string | undefined;
  // Aborting the observer alone leaves the Host running. Pause only this isolated task under its original login.
  function stop() {
    if (pending && owner && !owner.signal.aborted) void defaultFreeChatTaskClient.pause(pending).catch(() => undefined);
  }
  if (owner) signal?.addEventListener("abort", stop, { once: true });
  try {
    const reply = await defaultFreeChatTaskClient.send({
      responseContract, workspaceKey: selection.workspaceKey, rootScopeKey: selection.rootScopeKey ?? selection.workspaceKey, runtime: selection.runtime,
      preferredRuntimeId: selection.preferredRuntimeId, messages: [{ id, role: "user", content: prompt }], signal,
      ...(owner ? { onTask: (task: { id: string; ownerId: string; status: string }) => {
        pending = task.ownerId === owner.ownerId && ["ready", "running"].includes(task.status) ? task.id : undefined;
      } } : {}),
    });
    selection.assertSelected?.(); signal?.throwIfAborted();
    return reply.content;
  } finally { signal?.removeEventListener("abort", stop); }
}

export async function interpretJobSearchTurn(text: string, previous: JobSearchIntent | undefined, options: Options = {}): Promise<Turn> {
  options.signal?.throwIfAborted();
  if (/还没想好|不知道(?:要|想|能)?(?:找|做)什么|没想清楚|想先聊聊找什么工作/.test(text) && !/必须|排除|优先|不要/.test(text)) {
    return { intent: previous ?? { role: "", region: "", skills: [], rules: [] },
      question: "可以先不用想职位名称。回想一次你愿意多花点时间做的事，你更喜欢写代码做产品、分析数据、协调项目，还是其他事情？" };
  }
  let { intent, unresolved } = localTurn(text, previous);
  const config = options.llmConfig;
  const selection = options.model ?? (config && config.baseUrl.trim() && config.model.trim() && (config.provider === "ollama" || config.apiKey?.trim())
    ? { runtime: understandingModelRuntime(config), workspaceKey: "job-search-intent" } : undefined);
  if (selection && unresolved.length && unresolved.some(clause => !hasThreshold(clause))) {
    try {
      ({ intent, unresolved } = await modelEdits(selection, intent, unresolved, options.signal));
    } catch (error) {
      options.signal?.throwIfAborted(); options.model?.assertSelected?.();
      if (error instanceof Error && error.name === "IdentityBoundaryError") throw error;
      return { intent: JobSearchIntentSchema.parse(intent), question: `模型未能核对这次修改。${followUp(unresolved, intent)}` };
    }
  }
  const parsed = JobSearchIntentSchema.safeParse(intent);
  if (!parsed.success) return { intent: previous ?? { role: "", region: "", skills: [], rules: [] }, question: "这次修改超出了意向支持的范围。每个方向最多保留 12 项规则和 12 个技能，请缩小本次修改范围。" };
  const question = followUp(unresolved, parsed.data);
  return { intent: parsed.data, ...(question ? { question } : {}) };
}
