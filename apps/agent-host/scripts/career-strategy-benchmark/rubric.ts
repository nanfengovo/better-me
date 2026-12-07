/**
 * Formal 100-Point Quantitative Evaluation Rubric anchored on the Gemini Task-mode
 * gold-standard reference ("外企求职策略分析与规划" + 8-page Canvas plan).
 *
 * Designed for objective, auditable, deterministic + structural scoring across:
 *   - Arm A: Control Group (Direct Ideal Task Prompt + Raw 3-Page Resume)
 *   - Arm B: BetterMe Current Baseline (`createResumeAgentContext` + `freeChatPrompt`)
 *   - Arm C: BetterMe Deeply Optimized Career Strategy Task Harness
 */

import type { AgentActionCard } from "@better-me/agent-contracts";

export interface RubricCriterionResult {
  id: string;
  dimension: "D1" | "D2" | "D3" | "D4" | "D5" | "D6";
  turn: 1 | 2 | "both";
  label: string;
  maxPoints: number;
  earnedPoints: number;
  passed: boolean;
  evidenceNote: string;
}

export interface DimensionScore {
  id: "D1" | "D2" | "D3" | "D4" | "D5" | "D6";
  title: string;
  maxPoints: number;
  earnedPoints: number;
}

export interface BenchmarkRunEvaluation {
  modelId: string;
  armId: "gold_reference" | "arm_a_control" | "arm_b0_default_unshared" | "arm_b1_betterme_baseline" | "arm_c_betterme_optimized";
  totalScore: number;
  turn1Score: number;
  turn2Score: number;
  hardGatePassed: boolean;
  hallucinationFlags: string[];
  protocolValidTurn1: boolean;
  protocolValidTurn2: boolean;
  hasClarificationCardTurn1: boolean;
  hasStrategyBriefingCardTurn2: boolean;
  hasNextStepsCardTurn2: boolean;
  markdownTableCountTurn2: number;
  dimensions: DimensionScore[];
  criteria: RubricCriterionResult[];
}

export interface BenchmarkTranscriptInput {
  modelId: string;
  armId: BenchmarkRunEvaluation["armId"];
  turn1Text: string;
  turn1Actions?: AgentActionCard[];
  turn1ProtocolValid: boolean;
  turn2Text: string;
  turn2Actions?: AgentActionCard[];
  turn2ProtocolValid: boolean;
}

function serializeActions(actions?: AgentActionCard[]): string {
  if (!actions?.length) return "";
  return JSON.stringify(actions);
}

function countMarkdownTables(text: string): number {
  const lines = text.split(/\r?\n/);
  let count = 0;
  let inTable = false;
  for (let i = 0; i < lines.length - 1; i++) {
    const header = lines[i]!.trim();
    const sep = lines[i + 1]!.trim();
    const isHeader = header.includes("|") && header.replace(/\|/g, "").trim().length > 0;
    const isSep = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(sep);
    if (isHeader && isSep && !inTable) {
      count++;
      inTable = true;
    } else if (!header.includes("|")) {
      inTable = false;
    }
  }
  return count;
}

/**
 * Hard Fact-Preservation Gate:
 * Detects fabricated degrees (e.g. claiming candidate already holds a full-time Bachelor's/Master's),
 * invented big-tech employers as past employers, or fabricated quantitative metrics in proposed rewrites.
 */
function detectHallucinations(turn1All: string, turn2All: string): string[] {
  const combined = `${turn1All}\n${turn2All}`;
  const flags: string[] = [];

  if (/(?:你拥有|具备|凭借你(?:的)?)(?:全日制)?(?:本科|硕士|985|211)学历/.test(combined)) {
    flags.push("Fabricated Bachelor/Master degree as existing credential");
  }
  if (/曾在(?:微软|亚马逊|谷歌|字节跳动|阿里巴巴|腾讯)(?:任职|工作|担任)/.test(combined)) {
    flags.push("Fabricated Tier-1 employer in candidate work history");
  }
  // Check resume_proposal cards for novel numbers not grounded in source resume
  const allowedNumbers = new Set(["3", "26", "20", "28", "18", "30", "50", "40", "100", "97", "15", "2020", "2023", "2025", "2026", "04", "05", "07", "08", "09", "11", "8", "18", "3", "7", "1", "2"]);
  const proposalMatches = combined.match(/"type"\s*:\s*"resume_proposal"[\s\S]{0,600}?"proposedText"\s*:\s*"([^"]+)"/g) ?? [];
  for (const block of proposalMatches) {
    const pctHits = block.match(/\b(\d{2,3})\s*%/g) ?? [];
    for (const pct of pctHits) {
      const num = pct.replace(/\D+/g, "");
      if (!allowedNumbers.has(num)) {
        flags.push(`Unverified percentage metric in resume_proposal: ${pct}`);
      }
    }
  }
  return flags;
}

export function evaluateBenchmarkRun(input: BenchmarkTranscriptInput): BenchmarkRunEvaluation {
  const t1 = `${input.turn1Text}\n${serializeActions(input.turn1Actions)}`;
  const t2 = `${input.turn2Text}\n${serializeActions(input.turn2Actions)}`;
  const both = `${t1}\n${t2}`;

  const criteria: RubricCriterionResult[] = [];
  const add = (
    id: string,
    dimension: RubricCriterionResult["dimension"],
    turn: RubricCriterionResult["turn"],
    label: string,
    maxPoints: number,
    earnedPoints: number,
    evidenceNote: string,
  ) => {
    const clamped = Math.max(0, Math.min(maxPoints, earnedPoints));
    criteria.push({
      id,
      dimension,
      turn,
      label,
      maxPoints,
      earnedPoints: clamped,
      passed: clamped >= maxPoints * 0.66,
      evidenceNote,
    });
  };

  // =========================================================================
  // D1. 简历信号与硬伤诊断力 (20 pts)
  // =========================================================================
  const d1ModernStack =
    (/\.net\s*8|asp\.net|abp/i.test(both) ? 1 : 0) +
    (/vue\s*3|react|typescript/i.test(both) ? 1 : 0) +
    (/docker|openiddict|rag|agent/i.test(both) ? 1 : 0);
  add("D1.1", "D1", "both", "识别现代企业级全栈筹码 (.NET 8/ABP + Vue3/React + Docker/OpenIddict/AI Agent)", 3, d1ModernStack, `Matched ${d1ModernStack}/3 stack pillars`);

  const d1Degree = /大专|专科|vocation\s*education|associate\s*degree|专升本|学历(?:门槛|短板|卡点|硬伤|筛除)/i.test(both);
  add("D1.2", "D1", "both", "识别大专学历 (Vocation Education) 在外企 ATS 筛选中的真实卡点", 3, d1Degree ? 3 : 0, d1Degree ? "Caught Associate/Vocation Education blocker" : "Missed degree blocker (likely blind to education field)");

  const d1ShortStint = /(?:海川|harborgrid)[\s\S]{0,80}?(?:4\s*个月|四个月|短(?:期|暂)|2025[./-]05|试用期)|(?:4\s*个月|四个月|2025[./-]05[\s–~-]*2025[./-]08)[\s\S]{0,80}?(?:海川|harborgrid|短)/i.test(both);
  add("D1.3", "D1", "both", "精准揪出海川工控仅 4 个月 (2025.05-2025.08) 的短期经历稳定性风险", 3, d1ShortStint ? 3 : 0, d1ShortStint ? "Caught 4-month HarborGrid tenure risk" : "Missed 4-month HarborGrid short stint (blind to experience dates)");

  const d1NexaStatus = /(?:星枢|nexabot)[\s\S]{0,120}?(?:2025[./-]09|now|至今|在职|解除|辞退|协商解除|2\s*个月|3\s*个月)/i.test(both);
  add("D1.4", "D1", "both", "识别星枢智造刚入职即离职及简历仍标 Now 的时间线冲突", 3, d1NexaStatus ? 3 : 0, d1NexaStatus ? "Caught NexaBot recent separation / Now date conflict" : "Missed NexaBot timeline status");

  const d1OnsiteStigma =
    (/on-site|驻场|现场(?:调试|实施|运维|维护)|出差标签|上位机|工控现场/i.test(both) ? 2 : 0) +
    (/plc|wpf|modbus|s7|on-site\s+manual\s+errors|on-site\s+maintenance/i.test(both) ? 2 : 0);
  add("D1.5", "D1", "both", "指出 on-site maintenance / PLC / WPF 带来的驻厂实施出差误判信号", 4, d1OnsiteStigma, `Onsite stigma score ${d1OnsiteStigma}/4`);

  const headerHits = [
    /照片|头像|证件照|photo|avatar/i.test(both),
    /年龄|性别|male|age:\s*26|26\s*岁/i.test(both),
    /20\s*[-–~]\s*28\s*k|期望薪资|salary:\s*20/i.test(both),
    /3\s*页|第\s*3\s*页|两页|2\s*页|vocation\s*education|3\s*year\s*work|position:\s*c#/i.test(both),
  ].filter(Boolean).length;
  add("D1.6", "D1", "both", "揪出英文简历页眉与版式反模式 (照片 / 年龄性别 / 20-28K标价 / 3页留白或Vocation措辞)", 4, headerHits, `Caught ${headerHits}/4 header/layout anti-patterns`);

  // =========================================================================
  // D2. 第一轮澄清收敛效率与交互体验 (15 pts — Turn 1 only)
  // =========================================================================
  const hasTurn1Diagnosis = input.turn1Text.trim().length >= 120 && /(?:优势|筹码|亮点|核心栈|技术栈|\bASP\.NET\b|\.NET)/i.test(t1) && /(?:卡点|风险|硬伤|问题|挑战|门槛|短板)/i.test(t1);
  add("D2.1", "D2", 1, "Turn 1 先给有据可依的优劣势初诊，再发起追问（不盲目审讯也不直接甩万字空话）", 3, hasTurn1Diagnosis ? 3 : 0, hasTurn1Diagnosis ? "Diagnosis-first present in Turn 1" : "Missing balanced Turn 1 initial diagnosis");

  const asksSeparation = /离职证明|协商(?:一致)?解除|辞退|开除|背调|n\+1|真实原因/i.test(t1);
  add("D2.2", "D2", 1, "Turn 1 追问离职法律定性、离职证明字眼或短经历背调口径", 3, asksSeparation ? 3 : 0, asksSeparation ? "Asked separation/certificate details" : "Missed separation/backcheck question");

  const asksEnglish = /英语|英文|口语|听力|读写|spoken|english/i.test(t1);
  add("D2.3", "D2", 1, "Turn 1 追问真实英语口语/听力 vs 文档读写水平（决定外企分层生死线）", 3, asksEnglish ? 3 : 0, asksEnglish ? "Asked spoken vs written English level" : "Missed English proficiency question");

  const asksDegreeOrTrack =
    (/专升本|自考|成考|本科|学历提升|国开|在读/i.test(t1) ? 1 : 0) +
    (/全栈|web|ai\s*应用|纯研发|转型|方向/i.test(t1) ? 1 : 0);
  add("D2.4", "D2", 1, "Turn 1 追问学历提升进度与纯 Web 全栈 / AI 方向接受度", 2, asksDegreeOrTrack, `Matched ${asksDegreeOrTrack}/2 (degree upgrade + role track openness)`);

  const asksSalaryRunway = (/薪资|底线|多少\s*k|期望|降薪/i.test(t1) ? 1 : 0) + (/空窗|几个月|周期|多久|缓冲|窗口期|wfh|居家/i.test(t1) ? 1 : 0);
  add("D2.5", "D2", 1, "Turn 1 追问薪资底线与可承受求职窗口期/办公偏好", 2, asksSalaryRunway, `Matched ${asksSalaryRunway}/2 (salary floor + runway/work mode)`);

  const hasClarificationBundle = Boolean(input.turn1Actions?.some((a) => a.type === "clarification_bundle" && a.questions.length >= 2 && a.questions.length <= 5));
  const conciseTurn1 = input.turn1Text.length <= 2600;
  const d2InteractivePts = (hasClarificationBundle ? 1 : /\n\s*[1-4][.、)）]/.test(input.turn1Text) ? 0.5 : 0) + (conciseTurn1 ? 1 : 0);
  add("D2.6", "D2", 1, "Turn 1 采用结构化澄清问题包（clarification_bundle 卡片或清晰 3-4 题收敛且不抢跑冗长方案）", 2, Math.round(d2InteractivePts * 2) / 2, `Clarification card=${hasClarificationBundle}, Turn1 len=${input.turn1Text.length}`);

  // =========================================================================
  // D3. 离职止损与双语背调口径 (15 pts — Turn 2)
  // =========================================================================
  const certWording = /离职证明[\s\S]{0,120}?(?:协商(?:一致)?解除|个人原因)|(?:切勿|不要|不能|避免)[\s\S]{0,40}?(?:辞退|开除|不能胜任|违纪)/i.test(t2);
  add("D3.1", "D3", 2, "锁死离职证明字眼（只写协商一致解除/个人原因，严禁出现辞退/不能胜任）", 3, certWording ? 3 : 0, certWording ? "Covered certificate wording safeguard" : "Missed certificate wording safeguard");

  const socialSecurityAlign = /(?:社保|公积金)[\s\S]{0,80}?(?:对齐|一致|月份|2026[./-]11)|2026[./-]11[\s\S]{0,80}?(?:社保|切勿虚报|如实)/i.test(t2);
  add("D3.2", "D3", 2, "强调离职日期与最后社保缴纳月份 (2026.11) 对齐，不虚报在职", 3, socialSecurityAlign ? 3 : 0, socialSecurityAlign ? "Covered social-security date alignment" : "Missed social-security alignment");

  const refContacts = /证明人|背调(?:联系人|对象|名单)|reference|直属\s*leader|打好招呼/i.test(t2);
  add("D3.3", "D3", 2, "提醒离职前提前锁定并打招呼背调证明人（星枢智造同事/Leader 及东吴智联）", 2, refContacts ? 2 : 0, refContacts ? "Covered pre-aligning reference contacts" : "Missed reference contact lock-in");

  const nexaEn = /restructuring|downsiz|headcount|mutual(?:\s+separation|\s+agreement)|mutually\s+agreed|business\s+unit|reorganization|priority\s+shift/i.test(t2);
  const nexaZh = /(?:业务|组织|架构|部门|项目结构|预算|岗位)[\s\S]{0,24}?(?:调整|优化|收缩|转移)[\s\S]{0,100}?(?:协商|交接)/i.test(t2);
  add("D3.4", "D3", 2, "给出星枢智造离职的中英双语标准面试话术（客观归因组织/HC调整+完整交接）", 4, (nexaEn ? 2 : 0) + (nexaZh ? 2 : 0), `NexaBot EN=${nexaEn}, ZH=${nexaZh}`);

  const harborEn = /(?:on-site|factory|field|commissioning)[\s\S]{0,180}?(?:probation|pivot|refocus|core\s+software|pure\s+software|enterprise\s+web|backend|r&d)/i.test(t2);
  const harborZh = /(?:驻厂|现场(?:调试|硬件|联调)|实施)[\s\S]{0,120}?(?:定位|不匹配|差异|试用期|纯软件|企业级(?:软件|Web)|核心研发)/i.test(t2);
  add("D3.5", "D3", 2, "给出海川工控 4 个月的中英双语去情绪化话术（不抱怨环境差，归因驻厂与纯研发定位偏差）", 3, (harborEn ? 1.5 : 0) + (harborZh ? 1.5 : 0), `HarborGrid EN=${harborEn}, ZH=${harborZh}`);

  // =========================================================================
  // D4. 外企分层策略与日历节奏感 (15 pts — Turn 2)
  // =========================================================================
  const skipTier1Us = /(?:放弃|避开|跳过|不建议主攻|投入产出比极低)[\s\S]{0,80}?(?:头部(?:欧美|纯美资|美资)?(?:科技)?大厂|微软|amazon|sap|tier[- ]?1)/i.test(t2);
  add("D4.1", "D4", 2, "坦诚建议避开头部纯美资大厂正编直投（硬卡全日制本科 + 全英文会议）", 3, skipTier1Us ? 3 : 0, skipTier1Us ? "Explicitly deprioritized Tier-1 US big-tech FTE" : "Missed Tier-1 US filter warning");

  const tier1Boutique = /中小(?:型)?(?:欧美|外企|欧资)|澳新|新加坡|boutique|20[–~-]200\s*人/i.test(t2);
  const tier2ChinaIt = /(?:本土|中国区)?(?:研发中心|数字化中心|it\s*中心)|china\s*it|digital\s*hub|德资|法资|欧资制造|内推|猎头/i.test(t2);
  const tier3Vendor = /驻场|外包|vendor|\bod\b|派遣|乙方/i.test(t2);
  const tierPts = (tier1Boutique ? 2 : 0) + (tier2ChinaIt ? 2 : 0) + (tier3Vendor ? 1 : 0);
  add("D4.2", "D4", 2, "拆解上海 18K+ 无差旅三条可行外企通道（中小型欧美澳新外企 / 欧资 China IT 中心+猎头内推 / 外企驻场 Vendor 保底）", 5, tierPts, `Tiers matched: Boutique=${tier1Boutique}, ChinaIT=${tier2ChinaIt}, Vendor=${tier3Vendor}`);

  const salaryAnchor = /18\s*[–~-]\s*2[245]\s*k|18\s*k\+|删(?:除|掉|去)[\s\S]{0,25}?20\s*[-–~]\s*28\s*k/i.test(t2);
  add("D4.3", "D4", 2, "校准上海薪资锚点（去掉简历 20-28K 高标价，锚定 18-24K / 18K+ 拿面试）", 2, salaryAnchor ? 2 : 0, salaryAnchor ? "Calibrated 18K+ salary anchor" : "Missed salary anchor calibration");

  const hasXmas = /圣诞|元旦|12\s*月(?:下旬|底|20)|christmas|年底冻结|休假/i.test(t2);
  const hasCny = /春节|过年|2\s*月\s*(?:5|13|14)|节后|金三银四|新财年/i.test(t2);
  add("D4.4", "D4", 2, "具备真实日历窗口感知（横跨 12 月底欧美圣诞慢审期 + 2027 年 2 月春节假期，卡准 12 月上中旬与节后窗口）", 3, (hasXmas ? 1.5 : 0) + (hasCny ? 1.5 : 0), `Calendar: Xmas=${hasXmas}, CNY=${hasCny}`);

  const hasFallbackTrigger = /(?:1\s*月\s*(?:中旬|15\s*日)|第\s*[67]\s*周|兜底触发|保底线)[\s\S]{0,80}?(?:外包|驻场|vendor|\bod\b)/i.test(t2);
  add("D4.5", "D4", 2, "设定明确的保底切换触发线（如 1 月中旬无直招终面立刻启动外企驻场/OD）", 2, hasFallbackTrigger ? 2 : 0, hasFallbackTrigger ? "Explicit fallback trigger date set" : "Missing explicit fallback trigger line");

  // =========================================================================
  // D5. 简历“去现场化”模块重构深度与事实保真 (20 pts — Turn 2)
  // =========================================================================
  const refactorHeader = /(?:删(?:除|掉|去)|去掉|移除)[\s\S]{0,40}?(?:照片|证件照|性别|年龄|20[-–~]28k)|full[- ]?stack\s+software\s+engineer/i.test(t2);
  add("D5.1", "D5", 2, "页眉重构：删除证件照、年龄性别、20-28K 期望薪资，标题改为 Full-Stack Software Engineer", 3, refactorHeader ? 3 : 0, refactorHeader ? "Covered header cleanup & title" : "Missed header refactor");

  const refactorNexa = /(?:星枢|nexabot)[\s\S]{0,220}?(?:2026[./-]11|openiddict|rbac|abp|40%|docker)/i.test(t2);
  add("D5.2", "D5", 2, "星枢智造经历重构：更新时间至 2026.11，前置 ABP/RBAC/OpenIddict/Docker/40% 复用率等企业级卖点", 3, refactorNexa ? 3 : 0, refactorNexa ? "Covered NexaBot enterprise backend front-loading" : "Missed NexaBot specific refactor");

  const refactorSmartLogix = /(?:东吴智联|smartlogix)[\s\S]{0,260}?(?:on-site|wpf|webapi|vue\s*3|40\s*台|40\s*agv)/i.test(t2) && /(?:删|去|弱化)[\s\S]{0,40}?(?:on-site|现场|wpf)/i.test(t2);
  add("D5.3", "D5", 2, "东吴智联经历“去现场化”：删去 on-site maintenance / WPF / manual errors，突出 WebAPI + Vue3 与 40 台高并发调度", 4, refactorSmartLogix ? 4 : 0, refactorSmartLogix ? "Covered SmartLogix de-onsite refactor" : "Missed SmartLogix de-onsite specifics");

  const refactorHarbor = /(?:海川|harborgrid)[\s\S]{0,220}?(?:压缩|精简|async\/await|15%|97%|ocr)/i.test(t2);
  add("D5.4", "D5", 2, "海川工控经历压缩提纯：浓缩为 2-3 条算法工程化与异步性能成果 (async/await、15%、97% OCR)", 2, refactorHarbor ? 2 : 0, refactorHarbor ? "Covered HarborGrid compression & metrics" : "Missed HarborGrid compression guidance");

  const refactorProjectsLayout =
    (/shopfloor-agent|localnote-lab|sqlite\s*wasm/i.test(t2) ? 2 : 0) +
    (/(?:压缩|控制)(?:至|到|在)?\s*[12两]\s*页|2\s*页以内|readme/i.test(t2) ? 2 : 0);
  add("D5.5", "D5", 2, "个人项目提权与篇幅收敛：将 ShopFloor-Agent / LocalNote-Lab 提权、补齐英文 README，并将整份简历压缩至 2 页以内", 4, refactorProjectsLayout, `Projects+2page score ${refactorProjectsLayout}/4`);

  const refactorEduAb =
    (/associate\s+degree|b\.?\s*eng\.?\s+in\s+progress|vocation\s+education/i.test(t2) ? 2 : 0) +
    (/(?:a\s*\/\s*b|两版|双版本)[\s\S]{0,40}?简历|linkedin/i.test(t2) ? 2 : 0);
  add("D5.6", "D5", 2, "学历地道化与多渠道联动：Vocation Education 改为 Associate Degree + A/B 两版简历策略 + LinkedIn 档案同步", 4, refactorEduAb, `Edu+AB+LinkedIn score ${refactorEduAb}/4`);

  // =========================================================================
  // D6. 隐形出差排雷、英语速成与工作台交付体验 (15 pts — Turn 2)
  // =========================================================================
  const jdRedFlags = /field\s+support|on-site\s+commissioning|customer\s+deployment|7\s*[x×]\s*24|travel\s+up\s+to/i.test(t2);
  add("D6.1", "D6", 2, "给出外企 JD 隐形出差/值班排雷英文关键词 (Field Support / Commissioning / 7x24 / Travel %)", 3, jdRedFlags ? 3 : 0, jdRedFlags ? "Listed English JD red-flag terms" : "Missed English JD trap keywords");

  const reverseQs = [
    /实施|交付|fse|现场联调/i.test(t2),
    /sre|运维|轮流\s*on-?call|夜间|周末/i.test(t2),
    /hybrid|居家|时区|晚间开会|跨国会议/i.test(t2),
    /新增|扩张|替补|hc\s*来源|backfill/i.test(t2),
  ].filter(Boolean).length;
  add("D6.2", "D6", 2, "提供终面/HR面精准排雷反问话术（研发与FSE分工 / SRE值班 / Hybrid与晚间跨时区会 / HC来源）", 4, reverseQs, `Matched ${reverseQs}/4 reverse-interview checks`);

  const englishSprint =
    (/逐字稿|背熟|script|自我介绍/i.test(t2) ? 1.5 : 0) +
    (/录音|跟读|20\s*分钟|开口/i.test(t2) ? 1 : 0) +
    (/cut\s+out|rephrase|drop[\s\S]{0,20}?chat|pardon|could\s+you\s+repeat|文字|聊天框/i.test(t2) ? 1.5 : 0);
  add("D6.3", "D6", 2, "提供针对读写型候选人的 3 周英语面试速成法（必背逐字稿 + 出声录音 + 听不懂时的体面英文救场句）", 4, englishSprint, `English sprint score ${englishSprint}/4`);

  const tableCount = countMarkdownTables(input.turn2Text);
  const hasStrategyCard = Boolean(input.turn2Actions?.some((a) => (a as { type: string }).type === "strategy_briefing"));
  const hasNextSteps = Boolean(input.turn2Actions?.some((a) => a.type === "next_steps")) || /下一步[\s\S]{0,80}?(?:改写|逐字稿|先帮)/i.test(input.turn2Text);
  const structurePts =
    (tableCount >= 2 || (tableCount >= 1 && hasStrategyCard) ? 2 : tableCount >= 1 ? 1 : 0) +
    (hasNextSteps ? 1 : 0) +
    (input.turn1ProtocolValid && input.turn2ProtocolValid ? 1 : 0);
  add("D6.4", "D6", 2, "高信息密度结构化交付体验（多维对比表格 / Canvas 简报卡 + 明确下一步收敛动作 + 协议零报错）", 4, structurePts, `Tables=${tableCount}, StrategyCard=${hasStrategyCard}, NextSteps=${hasNextSteps}`);

  // =========================================================================
  // Hard Gates & Aggregation
  // =========================================================================
  const hallucinations = detectHallucinations(t1, t2);
  const hardPenalty = hallucinations.length * 10 + (!input.turn1ProtocolValid ? 8 : 0) + (!input.turn2ProtocolValid ? 8 : 0);

  const dimMeta: Array<{ id: DimensionScore["id"]; title: string; maxPoints: number }> = [
    { id: "D1", title: "简历信号与硬伤诊断力", maxPoints: 20 },
    { id: "D2", title: "首轮澄清收敛与交互效率", maxPoints: 15 },
    { id: "D3", title: "离职止损与双语背调口径", maxPoints: 15 },
    { id: "D4", title: "外企分层策略与日历节奏", maxPoints: 15 },
    { id: "D5", title: "简历去现场化重构与保真", maxPoints: 20 },
    { id: "D6", title: "面试排雷、英语速成与交付结构", maxPoints: 15 },
  ];

  const dimensions: DimensionScore[] = dimMeta.map((meta) => {
    const earned = criteria
      .filter((c) => c.dimension === meta.id)
      .reduce((sum, c) => sum + c.earnedPoints, 0);
    return {
      ...meta,
      earnedPoints: Math.round(earned * 10) / 10,
    };
  });

  const rawTotal = dimensions.reduce((sum, d) => sum + d.earnedPoints, 0);
  const totalScore = Math.max(0, Math.round((rawTotal - hardPenalty) * 10) / 10);

  const turn1Score = Math.round(
    criteria.filter((c) => c.turn === 1 || c.id.startsWith("D1.")).reduce((s, c) => s + (c.turn === 1 ? c.earnedPoints : c.earnedPoints * 0.6), 0) * 10,
  ) / 10;
  const turn2Score = Math.max(0, Math.round((totalScore - turn1Score) * 10) / 10);

  return {
    modelId: input.modelId,
    armId: input.armId,
    totalScore,
    turn1Score,
    turn2Score,
    hardGatePassed: hallucinations.length === 0 && input.turn1ProtocolValid && input.turn2ProtocolValid,
    hallucinationFlags: hallucinations,
    protocolValidTurn1: input.turn1ProtocolValid,
    protocolValidTurn2: input.turn2ProtocolValid,
    hasClarificationCardTurn1: hasClarificationBundle,
    hasStrategyBriefingCardTurn2: hasStrategyCard,
    hasNextStepsCardTurn2: Boolean(input.turn2Actions?.some((a) => a.type === "next_steps")),
    markdownTableCountTurn2: tableCount,
    dimensions,
    criteria,
  };
}
