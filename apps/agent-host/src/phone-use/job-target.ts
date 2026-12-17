import { parseDisclosedCardFields } from "@better-me/source-adapters";
import { extractSalaryFromText, FOREIGN_PAY_CURRENCY, splitRecruiterFooter } from "./platform-parsers.js";
import type { PhoneCollectedJob, PhoneJobReview, PhoneJobReviewStatus } from "./types.js";

// Bump when a change to the checks can alter previously recorded verdicts.
export const PHONE_REVIEW_PROCEDURE_VERSION = 4;

const dotNet = /(?:(?:asp\s*)?\.\s*net(?:\s*core)?\b|\bdot[ -]?net\b|\bc\s*#|\bcsharp\b)/iu;
const java = /\bjava\b/iu;
const node = /\b(?:node(?:[. -]?js)?|nestjs)\b/iu;
const backendStacks = [
  { label: ".NET", match: dotNet },
  { label: "Java", match: java },
  { label: "Node.js", match: node },
];
type BackendStack = typeof backendStacks[number];

const fullStack = /全[栈棧]|\bfull[\s-]*stack\b/iu;
const webFrontend = /前端|前後端|前后端|網頁|网页|\b(?:react(?:js)?|vue(?:\.js)?|angular|front[ -]?end|web ui)(?:\s*\d+)?\b/iu;
const desktopRole = /(?:\b(?:wpf|winforms|maui)\b|桌面|上位[机機]|设备软件|設備軟體|运动控制|運動控制|自动化工程师)/iu;
const roleWords = /(?:工程师|工程師|开发人员|開發人員|开发|開發|岗位|职位|招聘|\b(?:developer|engineer|jobs?)\b)/giu;
const cities = [
  "上海", "北京", "深圳", "广州", "杭州", "苏州", "南京", "成都", "武汉", "西安", "重庆", "天津",
  "厦门", "合肥", "长沙", "郑州", "青岛", "大连", "宁波", "无锡", "珠海",
];
const shanghaiDistricts = /浦东新区|黄浦区|徐汇区|长宁区|静安区|普陀区|虹口区|杨浦区|闵行区|宝山区|嘉定区|金山区|松江区|青浦区|奉贤区|崇明区/u;
const shanghaiDistrictLocation = new RegExp(`^(?:${shanghaiDistricts.source})(?:\\s|·|$)`, "u");
const cityAliases: Record<string, RegExp> = {
  上海: new RegExp(`上海|shanghai|${shanghaiDistricts.source}`, "iu"),
  远程: /远程|遠端|\bremote\b/iu,
};

function compact(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}+#.]/gu, "");
}

function roleText(text: string) {
  return text.normalize("NFKC").replace(roleWords, "").trim();
}

export function phoneSearchQueries(keyword: string): string[] {
  const normalized = keyword.normalize("NFKC");
  const short = roleText(keyword);
  const aliases = dotNet.test(normalized) && fullStack.test(normalized)
    ? ["C# 全栈", "ASP.NET Core 全栈", ".NET"]
    : dotNet.test(normalized) ? [short, "C#", ".NET", "ASP.NET Core"] : [short];
  return [keyword, ...aliases].filter((query, index, list) =>
    Boolean(query) && list.findIndex((item) => compact(item) === compact(query)) === index,
  );
}

type PhoneTargetCriterion = PhoneJobReview["criteria"][number];

const backend = /后端|後端|前后端|前後端|服务端|服務端|服务|服務|接口|\b(?:back[ -]?end|web\s*api|api|services?|asp\s*\.\s*net)\b/iu;
const builds = /开发|開發|实现|實現|构建|構建|维护|維護|搭建|编写|編寫|负责|負責|\b(?:build|built|develop|implement|maintain|own|design)(?:s|ing|ed|ment)?\b/iu;
const collaboration = /配合|协助|協助|对接|對接|联调|聯調|沟通|溝通|协同|协调|合作|(?:为|為|向|面向).{0,12}(?:前端|vue|react|angular).{0,16}(?:接口|服務|服务|api)|\b(?:collaborat\w*|coordinat\w*|liais\w*|work(?:ing)? with)\b/iu;
const skillsOnly = /熟悉|熟练|熟練|掌握|了解|优先|加分|经验者|經驗者|\b(?:familiar|proficien\w*|knowledge of|nice to have|experience (?:using|with))\b/iu;
const negateDuty = /(?:无需|無需|不(?:涉及|含|用|负责|負責|承担)|并非|並非)|\b(?:no|never|not|without)\b/iu;
const noFrontend = /(?:无需|不(?:涉及|含|用|负责|承担))[^，,。；;]{0,12}(?:前端|网页)|\bno front[ -]?end\b/iu;
const otherBackend = /\b(?:python|golang|php|ruby|kotlin)\b/iu;
const tooling = /构建工具|打包工具|构建脚本|构建链|前端构建|打包脚本|\b(?:bundl(?:er|ing)|toolchain|build (?:tools?|scripts?|pipeline)|webpack|vite)\b/iu;
const mobileFrontend = /\breact[ -]?native\b|小程序|安卓|移动端|移動端/iu;
const genericSoftware = /软件|軟體|开发|開發|\b(?:software|developer|programmer)\b/iu;

function criterion(label: string, status: PhoneJobReviewStatus, reason: string, quote?: string): PhoneTargetCriterion {
  return { label, status, reason, ...(quote ? { quote } : {}) };
}

function normalized(text: string): string {
  return text.normalize("NFKC");
}

function cityCriterion(card: PhoneCollectedJob, city: string): PhoneTargetCriterion {
  const quote = card.locationText?.trim();
  if (!quote) return criterion("工作地点", "pending", `岗位尚未提供可确认的${city}地点`);
  const location = normalized(splitRecruiterFooter(quote, card.platform)?.location ?? quote);
  const matches = cityAliases[city]?.test(location) ?? compact(location).includes(compact(city));
  if (matches) return criterion("工作地点", "matched", `地点符合${city}`, quote);
  const differentCity = cities.some((name) => name !== city && location.includes(name));
  return criterion("工作地点", differentCity && city !== "远程" ? "excluded" : "pending", `岗位地点未确认在${city}`, quote);
}

export function matchesPhoneJobCity(card: PhoneCollectedJob, city?: string): boolean {
  return !city || cityCriterion(card, city).status === "matched";
}

// Retain actual substrings of the observation for UI citations. Do not join tags,
// company/recruiter names, and adjacent duties into a new apparent sentence.
function jobEvidence(card: PhoneCollectedJob) {
  const metadata = [card.company, card.recruiterText].filter((item): item is string => !!item?.trim());
  const phrases = (value: string) => value.split(/[\n。；;，,！？]+/u).map((part) => part.trim()).filter(Boolean);
  const details = phrases(card.jdText ?? "");
  const summaries = phrases(card.cardText).filter((line) =>
    line !== card.title && !metadata.some((item) => line.includes(item)),
  );
  return {
    duties: [...details, ...summaries],
    searchable: [card.title, ...details, ...summaries, ...card.tags],
  };
}

function isDuty(text: string) {
  return builds.test(text) && !skillsOnly.test(text) && !negateDuty.test(text);
}

function fullStackCriteria(card: PhoneCollectedJob, duties: string[], stack?: BackendStack) {
  const title = normalized(card.title);
  const backendLabel = stack ? `${stack.label} 后端职责` : "后端职责";
  const frontendLabel = "Web 前端职责";
  const explicitTitle = fullStack.test(title);
  const stackInTitle = stack?.match.test(title);
  const mentionsOtherStack = (line: string) => otherBackend.test(line) ||
    backendStacks.some(item => item !== stack && item.match.test(line));
  const frontWork = duties.find(raw => {
    const line = normalized(raw);
    return webFrontend.test(line) && isDuty(line) && !collaboration.test(line)
      && (!mobileFrontend.test(line) || /\bweb\b|网页|網頁/iu.test(line));
  });
  const backWork = duties.find(raw => {
    const line = normalized(raw);
    if (!isDuty(line) || !backend.test(line)) return false;
    if (!stack) return true;
    if (stack.match === node && tooling.test(line)) return false;
    return stack.match.test(line) || (stackInTitle && !mentionsOtherStack(line));
  });
  const otherWork = stack && !backWork && duties.find(raw => {
    const line = normalized(raw);
    return isDuty(line) && backend.test(line) && mentionsOtherStack(line) && !stack.match.test(line);
  });
  const toolOnly = stack?.match === node && !backWork &&
    duties.find(line => node.test(normalized(line)) && tooling.test(normalized(line)));
  const incompatibleTitle = stack && !stackInTitle && !backWork && mentionsOtherStack(title);
  const desktop = desktopRole.test(title);
  const back = backWork
    ? criterion(backendLabel, "matched", "岗位工作内容中有后端开发依据", backWork)
    : !otherWork && !toolOnly && (explicitTitle || /后端|後端|back[ -]?end/iu.test(title)) && (!stack || stackInTitle)
      ? criterion(backendLabel, "matched", "岗位标题明确标注该方向", card.title)
      : criterion(backendLabel, incompatibleTitle ? "excluded" : "pending",
        incompatibleTitle ? "标题列出其他后端技术方向" : otherWork ? "已观察到的后端职责使用其他技术栈" :
          toolOnly ? "现有证据仅显示 Node.js 用于构建工具" : "待补充对应的后端开发职责",
        incompatibleTitle ? card.title : otherWork || toolOnly || undefined);

  const negative = duties.find(line => noFrontend.test(normalized(line)));
  const desktopDuty = duties.find(line => desktopRole.test(normalized(line)) && isDuty(normalized(line)));
  const collaborationOnly = duties.find(line => webFrontend.test(normalized(line)) && collaboration.test(normalized(line)));
  let front: PhoneTargetCriterion;
  if (negative) {
    front = criterion(frontendLabel, "excluded", "岗位明确排除前端职责", negative);
  } else if (frontWork) {
    front = criterion(frontendLabel, "matched", "岗位工作内容包含前端开发", frontWork);
  } else if (desktop || (collaborationOnly && /后端|後端|back[ -]?end/iu.test(title))) {
    front = criterion(frontendLabel, "excluded", desktop ? "标题指向设备、桌面或自动化方向" : "后端岗位仅提及前端协作",
      desktop ? card.title : collaborationOnly);
  } else if (explicitTitle && (desktopDuty || collaborationOnly)) {
    front = criterion(frontendLabel, "pending", "实际工作内容仅显示桌面开发或前端协作，待核实全栈标题", desktopDuty || collaborationOnly);
  } else if (explicitTitle) {
    front = criterion(frontendLabel, "matched", "岗位标题明确标注全栈", card.title);
  } else {
    front = criterion(frontendLabel, "pending", "待补充本人承担 Web 前端开发的依据", collaborationOnly);
  }
  return [back, front];
}

// A cropped card may lack the location row. Only apply the domestic range
// convention to rule out low offers, never to qualify an unconfirmed salary.
const nonMainland = /境外|海外|国外|驻外|外派|出海|香港|澳门|澳門|台湾|臺灣|台北|臺北|新加坡|日本|东京|東京|美国|英国|欧洲|澳洲|加拿大|韩国|越南|泰国|马来西亚|迪拜|\b(?:hong\s*kong|macau|macao|taiwan|taipei|singapore|japan|tokyo|london|new york|overseas|abroad|HK|TW|SG|USA)\b/iu;
const otherPayBasis = /年薪|年包|日薪|时薪|周薪|\/(?:年|周|天|时|日|小时|yr|year|wk|week|day|hr|hour)/iu;

/** A published monthly floor is checked before bonuses, annualization or currency conversion. */
function monthlyPayCriterion(card: PhoneCollectedJob, floor: number): PhoneTargetCriterion {
  const quote = card.salaryText?.trim();
  const label = `公布月薪下限 ≥ ${floor.toLocaleString("en-US")} 元`;
  if (!quote) return criterion(label, "pending", "岗位尚未披露可核验的薪资", undefined);
  const raw = quote.normalize("NFKC").trim();
  // Older OCR results sometimes left the qualifier next to the original
  // range in the screenshot text, outside the parsed salary field.
  const foreign = FOREIGN_PAY_CURRENCY.test(raw) || normalized(card.cardText).split("\n").some(line => {
    if (!line.includes(raw)) return false;
    const salary = extractSalaryFromText(line).salary;
    return salary?.includes(raw) && FOREIGN_PAY_CURRENCY.test(salary);
  });
  if (foreign) return criterion(label, "pending", "薪资含外币标记，待核实人民币月薪下限", quote);
  const monthlyPrefix = /^月薪/u.test(raw);
  const displayed = raw.replace(/^月薪\s*/u, "").replace(/[•*]/gu, "·").replace(/\/mo(?:nth)?\b/iu, "/月");
  const locationText = splitRecruiterFooter(card.locationText ?? "", card.platform)?.location ?? card.locationText;
  const fields = parseDisclosedCardFields({ title: card.title, locationText, salaryText: displayed });
  const pay = fields.compensations?.[0];
  // Domestic Apps can display K/month without a currency when the posting location is in mainland China.
  const domesticListing = card.platform !== "linkedin" && (fields.locations?.length ?? 0) > 0 &&
    fields.locations?.every(place => place.countryCode === "CN" || (!place.countryCode && shanghaiDistrictLocation.test(place.raw)));
  const missingPlace = !card.locationText?.trim() && !fields.locations?.length;
  const conventionalK = /\d\s*k\s*$/iu.test(displayed);
  const lowDomesticRange = card.platform !== "linkedin" && missingPlace &&
    pay?.min !== undefined && pay.min > 0 && pay.min < floor && pay.max !== undefined &&
    (conventionalK || monthlyPrefix || pay.period === "month") &&
    ![card.title, card.cardText, ...card.tags, card.jdText ?? ""].some(value =>
      nonMainland.test(value) || otherPayBasis.test(normalized(value)) || FOREIGN_PAY_CURRENCY.test(normalized(value)));
  const clearCurrency = pay?.currency === "CNY" || domesticListing || lowDomesticRange;
  const conventionalMonthly = conventionalK && (domesticListing || lowDomesticRange);
  const clearPeriod = pay?.period === "month" || (pay?.period === "unknown" && (monthlyPrefix || conventionalMonthly));
  if (pay?.min === undefined || !clearCurrency || !clearPeriod) {
    return criterion(label, "pending", "缺少可确认的人民币月薪下限", quote);
  }
  const matches = pay.min >= floor;
  return criterion(label, matches ? "matched" : "excluded",
    `公布月薪下限为 ${pay.min.toLocaleString("en-US")} 元，${matches ? "达到" : "低于"}本轮门槛`, quote);
}

/** Classify from the card and its own description, retaining the exact observations used. */
export function assessPhoneJobTarget(card: PhoneCollectedJob, keyword?: string, city?: string, minMonthlyCny?: number): PhoneJobReview {
  const criteria: PhoneTargetCriterion[] = [];
  const target = normalized(keyword ?? "").trim();
  const { duties, searchable } = jobEvidence(card);
  const requestedStack = backendStacks.find(stack => stack.match.test(target));
  const requiresFullStack = fullStack.test(target);
  if (requiresFullStack) {
    criteria.push(...fullStackCriteria(card, duties, requestedStack));
  } else if (requestedStack) {
    const quote = searchable.find(line => requestedStack.match.test(normalized(line)));
    criteria.push(criterion(`${requestedStack.label} 技术方向`, quote ? "matched" : "pending",
      quote ? "岗位材料包含目标技术栈" : `待补充 ${requestedStack.label} 技术依据`, quote));
  }

  // Keep framework versions together. An experience requirement such as “3年”
  // on the same card cannot turn Vue 2 into Vue 3.
  const frameworkTerm = String.raw`(?:vue|react|angular)(?:\.?js)?(?:\s*\d+)?`;
  const frameworkGroups = new RegExp(`\\b${frameworkTerm}(?:\\s*(?:[/／]|或者?|\\bor\\b)\\s*${frameworkTerm})*\\b`, "giu");
  const remaining = roleText(target.replace(frameworkGroups, (group: string) => {
    const alternatives = Array.from(group.matchAll(/(vue|react|angular)(?:\.?js)?(?:\s*(\d+))?/giu),
      ([, framework, version]) => new RegExp(`\\b${framework}(?:\\.?js)?\\s*${version ?? "\\d*"}\\b`, "iu"));
    const quote = searchable.find(line => alternatives.some(matcher => matcher.test(normalized(line))));
    criteria.push(criterion(group, quote ? "matched" : "pending", quote ? "岗位材料列出所需框架" : "待补充指定框架或版本的依据", quote));
    return " ";
  }).replace(new RegExp(fullStack.source, "giu"), " "));
  const aspCore = /asp\s*\.\s*net\s*core\b/iu;
  const netCore = /(?:\.\s*net|dotnet)\s*core\b/iu;
  if (netCore.test(target)) {
    const framework = aspCore.test(target) ? "ASP.NET Core" : ".NET Core";
    const required = framework === "ASP.NET Core" ? aspCore : netCore;
    const quote = searchable.find(line => required.test(normalized(line)));
    criteria.push(criterion(framework, quote ? "matched" : "pending",
      quote ? `岗位材料明确列出 ${framework}` : `待补充 ${framework} 依据`, quote));
  }
  const residual = requestedStack ? remaining.replace(new RegExp(requestedStack.match.source, "giu"), " ") : remaining;
  const tokens = residual.split(/[\s/、，,]+/u).flatMap(token =>
    token.includes("++") ? [token] : token.split("+"),
  ).filter(token => /[\p{L}\p{N}]/u.test(token));
  if (!tokens.length && target && !criteria.length) tokens.push(target);
  for (const token of tokens) {
    // Web responsibilities are already evaluated using duties and frameworks above.
    if (requiresFullStack && /^web$/iu.test(token)) continue;
    const quote = searchable.find(line => compact(line).includes(compact(token)));
    criteria.push(criterion(token, quote ? "matched" : "pending", quote ? "在岗位材料中找到关键词" : "已有材料未显示目标关键词", quote));
  }
  if (city) criteria.push(cityCriterion(card, city));
  if (minMonthlyCny !== undefined) criteria.push(monthlyPayCriterion(card, minMonthlyCny));
  const status = criteria.some(item => item.status === "excluded") ? "excluded"
    : criteria.some(item => item.status === "pending") ? "pending" : "matched";
  return { status, criteria, procedureVersion: PHONE_REVIEW_PROCEDURE_VERSION };
}

export function matchesPhoneJobTarget(card: PhoneCollectedJob, keyword?: string, city?: string): boolean {
  return assessPhoneJobTarget(card, keyword, city).status === "matched";
}

export function canInspectPhoneJobForTarget(card: PhoneCollectedJob, keyword?: string): boolean {
  if (!keyword) return true;
  const title = normalized(card.title);
  return fullStack.test(normalized(keyword)) && !desktopRole.test(title)
    && (dotNet.test(title) || fullStack.test(title) || genericSoftware.test(title));
}
