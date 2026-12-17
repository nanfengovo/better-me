import { createHash } from "node:crypto";
import { normalizeJobDedupKey, reconcilePhoneJobEvidence } from "./job-evidence.js";
import {
  PHONE_PLATFORM_NAMES,
  type PhoneCollectedJob,
  type PhoneHumanGate,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhoneSegmentedCard,
} from "./types.js";

const FORBIDDEN_WRITE_ACTION_PATTERNS: readonly RegExp[] = [
  /立即沟通/u,
  /继续沟通/u,
  /投递简历/u,
  /立即投递/u,
  /一键投递/u,
  /确认投递/u,
  /发送简历/u,
  /立即申请/u,
  /申请职位/u,
  /打招呼/u,
  /^发送$/u,
  /点击发送/u,
  /交换微信/u,
  /交换电话/u,
  /\beasy\s+apply\b/i,
  /\bsubmit\s+application\b/i,
  /\bsend\s+application\b/i,
  /\bapply\s+now\b/i,
  /\bmessage\s+recruiter\b/i,
];

const DEVICE_LOCKED_RE =
  /iPhone\s*使用中|正在使用\s*iPhone|锁定\s*iPhone|解锁\s*iPhone|镜像已结束|镜像已暂停|iPhone\s*镜像未连接|无法连接到\s*iPhone|iPhone\s+(?:is\s+)?in\s+Use|Lock\s+your\s+iPhone|Unlock\s+iPhone\s+to\s+use|iPhone\s+Mirroring\s+ended|Unable\s+to\s+Connect/iu;

const CAPTCHA_RE =
  /拖动下方滑块|向右滑动|滑动验证|滑块验证|安全验证|图形验证|点击依次|请依次点击|极验|人机验证|拼图验证|完成下方验证|请完成验证|验证码错误.*重试|verify\s+you\s+are\s+human|security\s+verification|complete\s+the\s+puzzle|captcha/iu;

const RISK_CONTROL_RE =
  /账号异常|访问频率过快|操作过于频繁|行为异常|网络环境异常|暂时限制访问|风险提示|系统检测到您的访问异常|unusual\s+activity\s+detected|temporarily\s+restricted/iu;

const LOGIN_PROMPT_RE =
  /手机号登录|验证码登录|微信一键登录|本机号码一键登录|请先登录|登录后查看|注册[/／]登录|立即登录|扫码登录|密码登录|sign\s+in\s+to\s+linkedin|join\s+linkedin|sign\s+in\s+to\s+view|log\s+in\s+to\s+continue/iu;

// Matches domestic & global salary formats:
// 20-40K, 30-60K·18薪, 15-25K·13薪, 1.5-2.5万, 1.5-2.5万/月, 20-35万/年, 40-60万,
// 200-300元/天, $140K - $190K/yr, ¥30,000 - ¥50,000/mo, CNY 25-40K, 面议
// Explicitly excludes byte-size units (3 KB, 7 KB, 512KB) via (?![Bb]\b).
const SALARY_EXACT_OR_EMBEDDED_RE =
  /(?:(?:CNY|RMB|USD|HKD|SGD|EUR|GBP|¥|\$)\s*)?(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?\s*(?:[Kk](?![Bb]\b)|[万Ww])?\s*[-–—~至]\s*(?:(?:¥|\$)\s*)?(?:\d{1,3}(?:,\d{3})+|\d{1,8})(?:\.\d{1,2})?\s*(?:[Kk](?![Bb]\b)|[万Ww](?:元)?|元)(?:\s*[/／]\s*(?:时|天|周|月|年|hr|day|wk|mo|yr|year|month))?(?:\s*[·•*×xX–—-]\s*\d{1,2}\s*薪)?|(?:¥|\$)\s*\d{2,3}(?:,\d{3})+(?:\s*[-–—~]\s*(?:¥|\$)?\s*\d{2,3}(?:,\d{3})+)?(?:\s*[/／]\s*(?:yr|year|mo|month|hr))?|\b\d{2,3}\s*[Kk](?![Bb]\b)\s*[-–—~]\s*\d{2,3}\s*[Kk](?![Bb]\b)(?:\s*[/／]\s*(?:yr|mo))?|(?:薪资|薪酬)?面议/iu;

const FILE_OR_SYSTEM_NOISE_RE =
  /\b\d+(?:\.\d+)?\s*[KMGT]B\b|\b20\d{2}[/-]\d{1,2}[/-]\d{1,2}\s+\d{1,2}:\d{2}\b/iu;

const EXPERIENCE_RE =
  /^(?:\d{1,2}\s*[-–—~至]\s*\d{1,2}\s*年|\d{1,2}\s*年以上|1\s*年以内|经验不限|无经验|经验不限|在校[/／]?应届|应届(?:毕业生|生)?|\d{1,2}\+?\s*years?(?:\s+exp(?:erience)?)?)$/iu;

const EDUCATION_RE =
  /^(?:博士|硕士|研究生|本科|统招本科|全日制本科|大专|专科|中专[/／]?中技|中专|高中|学历不限|bachelor'?s?|master'?s?|ph\.?d\.?)$/iu;

const COMPANY_FINANCING_RE =
  /^(?:未融资|天使轮|Pre-?[AB]轮|[A-D]轮|D轮及以上|已上市|上市公司|不需要融资|战略融资)$/iu;

const COMPANY_SCALE_RE =
  /^(?:\d{1,5}\s*[-–—~]\s*\d{1,6}\s*人|\d{1,6}\s*人以上|少于\s*\d+\s*人|\d+[+-]?\s*employees)$/iu;

const COMPANY_OWNERSHIP_RE =
  /^(?:民营(?:公司|企业)?|国企|央企|外资(?:欧美|非欧美)?|外商独资|中外合资|合资|股份制企业|事业单位)$/iu;

const RECRUITER_RE =
  /^(?:[\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9\s._-]{0,16}[·•]\s*(?:Recruiter|HR[A-Za-z]*|招聘[\u4e00-\u9fa5A-Za-z]*|猎头[\u4e00-\u9fa5A-Za-z]*|人事[\u4e00-\u9fa5A-Za-z]*|人才[\u4e00-\u9fa5A-Za-z]*|顾问|总监|经理|主管|专家|负责人|合伙人|CEO|CTO|创始人|联合创始人|Leader|Director|Manager)[^\n]*|[\u4e00-\u9fa5]{1,3}(?:先生|女士)(?:[·•\s][\u4e00-\u9fa5A-Za-z0-9/_-]+)?|猎头顾问[^\n]*)$/iu;

const DOMESTIC_CITY_OR_DISTRICT_RE =
  /(?:北京|上海|广州|深圳|杭州|苏州|成都|南京|武汉|西安|重庆|天津|长沙|郑州|东莞|佛山|宁波|青岛|无锡|合肥|厦门|济南|福州|大连|珠海|惠州|嘉兴|常州|南通|中山|绍兴|太原|沈阳|长春|哈尔滨|石家庄|南昌|昆明|贵阳|南宁|海口|兰州|银川|西宁|乌鲁木齐|呼和浩特|香港|澳门|台北|浦东新区|海淀区|朝阳区|南山区|福田区|宝安区|龙岗区|龙华区|西湖区|余杭区|滨江区|萧山区|拱墅区|上城区|姑苏区|工业园区|高新区|武侯区|高新南区|天河区|番禺区|黄埔区|徐汇区|静安区|长宁区|闵行区|杨浦区|黄浦区|普陀区|虹口区|嘉定区|松江区|青浦区|奉贤区|临港|张江|漕河泾|陆家嘴|望京|西二旗|中关村|粤海街道|前海|未来科技城)/u;

const GLOBAL_LOCATION_RE =
  /(?:\b(?:Shanghai|Beijing|Shenzhen|Guangzhou|Hangzhou|Suzhou|Chengdu|Hong\s+Kong|Singapore|Tokyo|London|New\s+York|San\s+Francisco|Seattle|Sydney|Melbourne|Toronto|Berlin|Remote)\b(?:,\s*[A-Za-z\s]+)?(?:\s*\((?:On-site|Hybrid|Remote)\))?|(?:中国|美国|新加坡|日本|英国|澳大利亚|加拿大|德国)\s*[\u4e00-\u9fa5]+(?:\s*\((?:现场办公|混合办公|远程办公|On-site|Hybrid|Remote)\))?)/iu;

const LINKEDIN_FOOTER_RE =
  /^(?:promoted|推广|easy\s+apply|简易申请|actively\s+recruiting|正在积极招聘|be\s+an\s+early\s+applicant|viewed|已浏览|\d+\s*(?:minute|hour|day|week|month)s?\s+ago|\d+\s*(?:分钟|小时|天|周|个月)前|刚刚)$/iu;

const CHROME_NOISE_EXACT_RE =
  /^(?:推荐|附近|最新|最新职位|优选|全部|筛选|城市|位置|薪资|经验|学历|行业|规模|职位|有了|消息|我的|首页|社区|发现|职言|简历|热门|立即开聊|jobs|my\s+network|notifications|messaging|home|post|\d{1,2}:\d{2}|5G|4G|LTE|Wi-?Fi|\d{1,3}%|[×xX✕✖]|<|‹|›|\.\.\.|•••)$/iu;

const COMPANY_INDICATOR_RE =
  /(?:集团|科技|技术|网络|信息|软件|智能|机器人|自动化|汽车|半导体|电子|医疗|生物|医药|金融|银行|证券|基金|保险|控股|实业|制造|能源|物流|电商|传媒|游戏|咨询|研究院|实验室|大学|学院|有限(?:责任)?公司|股份|企业|\b(?:Inc\.?|Corp\.?|LLC|Ltd\.?|Co\.?|Group|Tech|Technologies|Labs?|AI|Systems|Robotics|Motor|Tesla|PDD|ByteDance|Tencent|Alibaba|Baidu|Meituan|Huawei|Xiaomi|JD|Microsoft|Google|Apple|Amazon|Meta|NVIDIA)\b|某[\u4e00-\u9fa5]{2,12}(?:公司|企业|集团|大厂))/iu;

function cleanWhitespace(input: string): string {
  return input.replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\s+/gu, " ").trim();
}

export { normalizeJobDedupKey };

export function buildPhoneCollectedJobId(
  platform: PhonePlatform,
  title: string,
  company: string,
  locationText?: string,
): string {
  const key = `${platform}|${cleanWhitespace(title).normalize("NFKC").toLowerCase()}|${cleanWhitespace(company).normalize("NFKC").toLowerCase()}|${cleanWhitespace(locationText ?? "").normalize("NFKC").toLowerCase()}`;
  return `phone-job-${createHash("sha256").update(key).digest("hex").slice(0, 16)}`;
}

export function isForbiddenWriteActionText(text: string): {
  blocked: boolean;
  matched?: string;
} {
  const cleaned = cleanWhitespace(text);
  if (!cleaned) return { blocked: false };
  for (const pattern of FORBIDDEN_WRITE_ACTION_PATTERNS) {
    const m = cleaned.match(pattern);
    if (m) {
      return { blocked: true, matched: m[0] };
    }
  }
  return { blocked: false };
}

/** Continuity's idle screen contains only the centred status and one resume button. */
export function pausedMirrorButton(blocks: readonly PhoneOcrBlock[]) {
  if (blocks.length !== 2) return undefined;
  const [title, button] = [...blocks].sort((a, b) => a.center[1] - b.center[1]);
  if (!title || !button || !/^(?:连接已?暂停|connection paused)$/iu.test(cleanWhitespace(title.text)) ||
      !/^(?:继续|resume|continue)$/iu.test(cleanWhitespace(button.text))) return undefined;
  if (Math.abs(title.center[0] - 0.5) > 0.06 || Math.abs(button.center[0] - 0.5) > 0.06 ||
      title.center[1] < 0.45 || title.center[1] > 0.6 ||
      button.center[1] <= title.center[1] + 0.05 || button.center[1] > 0.76) return undefined;
  return button;
}

export function detectHumanGateFromBlocks(blocks: readonly PhoneOcrBlock[]): PhoneHumanGate | null {
  if (!blocks.length) return null;
  if (pausedMirrorButton(blocks)) return { reason: "device_locked", matchedText: "连接暂停", confidence: 0.98 };

  for (const block of blocks) {
    const t = cleanWhitespace(block.text);
    if (!t) continue;
    if (DEVICE_LOCKED_RE.test(t)) {
      return { reason: "device_locked", matchedText: t.slice(0, 120), confidence: 0.97 };
    }
    if (CAPTCHA_RE.test(t)) {
      return { reason: "captcha", matchedText: t.slice(0, 120), confidence: 0.96 };
    }
    if (RISK_CONTROL_RE.test(t)) {
      return { reason: "risk_control", matchedText: t.slice(0, 120), confidence: 0.95 };
    }
    if (LOGIN_PROMPT_RE.test(t)) {
      return { reason: "login", matchedText: t.slice(0, 120), confidence: 0.94 };
    }
  }

  // Combined multi-block check when prompt text is split across adjacent blocks
  const joined = blocks.map((b) => cleanWhitespace(b.text)).filter(Boolean).join(" ");
  if (DEVICE_LOCKED_RE.test(joined)) {
    const m = joined.match(DEVICE_LOCKED_RE);
    return { reason: "device_locked", matchedText: (m?.[0] ?? joined).slice(0, 120), confidence: 0.93 };
  }
  if (CAPTCHA_RE.test(joined)) {
    const m = joined.match(CAPTCHA_RE);
    return { reason: "captcha", matchedText: (m?.[0] ?? joined).slice(0, 120), confidence: 0.92 };
  }
  if (RISK_CONTROL_RE.test(joined)) {
    const m = joined.match(RISK_CONTROL_RE);
    return { reason: "risk_control", matchedText: (m?.[0] ?? joined).slice(0, 120), confidence: 0.91 };
  }
  if (LOGIN_PROMPT_RE.test(joined)) {
    const m = joined.match(LOGIN_PROMPT_RE);
    return { reason: "login", matchedText: (m?.[0] ?? joined).slice(0, 120), confidence: 0.9 };
  }

  // A separate consent row and login button can appear without a phone
  // input or an SMS prompt. Keep account fields out of the diagnostic.
  if (/隐私(?:政策|协议)|用户协议|服务协议/u.test(joined) &&
      blocks.some(b => /^(?:登录|注册|登录\s*[/／]\s*注册|注册\s*[/／]\s*登录)$/u.test(cleanWhitespace(b.text)))) {
    return { reason: "login", matchedText: "登录与协议确认", confidence: 0.9 };
  }

  // Minimal login screen with phone input + get verification code
  if (/获取验证码/u.test(joined) && /(?:手机号|登录|注册)/u.test(joined)) {
    return { reason: "login", matchedText: "获取验证码", confidence: 0.9 };
  }

  return null;
}

interface VisualRow {
  yCenter: number;
  yTop: number;
  yBottom: number;
  blocks: PhoneOcrBlock[];
  text: string;
  hasSalary: boolean;
}

function normalizeBlockCoords(block: PhoneOcrBlock): PhoneOcrBlock {
  const [x0, y0, x1, y1] = block.bbox;
  const cx = block.center?.[0] ?? (x0 + x1) / 2;
  const cy = block.center?.[1] ?? (y0 + y1) / 2;
  return {
    id: block.id,
    text: cleanWhitespace(block.text),
    confidence: block.confidence,
    bbox: [x0, y0, x1, y1],
    center: [cx, cy],
  };
}

function groupBlocksIntoVisualRows(blocks: readonly PhoneOcrBlock[]): VisualRow[] {
  const cleaned = blocks
    .map(normalizeBlockCoords)
    .filter((b) => {
      if (!b.text) return false;
      // Exclude status bar / search header & bottom navigation tab bar
      if (b.center[1] < 0.115 || b.center[1] > 0.915) return false;
      if (CHROME_NOISE_EXACT_RE.test(b.text)) return false;
      return true;
    })
    .sort((a, b) => a.center[1] - b.center[1] || a.bbox[0] - b.bbox[0]);

  const rows: VisualRow[] = [];
  for (const block of cleaned) {
    const last = rows.at(-1);
    if (last && Math.abs(block.center[1] - last.yCenter) <= 0.019) {
      last.blocks.push(block);
      last.blocks.sort((a, b) => a.bbox[0] - b.bbox[0]);
      last.yTop = Math.min(last.yTop, block.bbox[1]);
      last.yBottom = Math.max(last.yBottom, block.bbox[3]);
      last.yCenter =
        last.blocks.reduce((acc, item) => acc + item.center[1], 0) / last.blocks.length;
      last.text = last.blocks.map((item) => item.text).join(" ");
      last.hasSalary = SALARY_EXACT_OR_EMBEDDED_RE.test(last.text);
    } else {
      rows.push({
        yCenter: block.center[1],
        yTop: block.bbox[1],
        yBottom: block.bbox[3],
        blocks: [block],
        text: block.text,
        hasSalary: SALARY_EXACT_OR_EMBEDDED_RE.test(block.text),
      });
    }
  }
  return rows;
}

function buildSegmentedCardFromRows(index: number, rows: readonly VisualRow[]): PhoneSegmentedCard {
  const blocks = rows.flatMap((r) => r.blocks);
  let x0 = 1;
  let y0 = 1;
  let x1 = 0;
  let y1 = 0;
  for (const b of blocks) {
    x0 = Math.min(x0, b.bbox[0]);
    y0 = Math.min(y0, b.bbox[1]);
    x1 = Math.max(x1, b.bbox[2]);
    y1 = Math.max(y1, b.bbox[3]);
  }
  if (x0 > x1) {
    x0 = 0.05;
    x1 = 0.95;
  }
  if (y0 > y1) {
    y0 = 0.2;
    y1 = 0.35;
  }
  // Tap safely on the left-center upper third of the card (avoids right-side '×' close button and bottom avatar)
  const tapX = Math.min(0.62, Math.max(0.24, x0 + (x1 - x0) * 0.38));
  const tapY = Math.min(0.88, Math.max(0.14, y0 + (y1 - y0) * 0.28));
  return {
    index,
    bbox: [
      Number(x0.toFixed(4)),
      Number(y0.toFixed(4)),
      Number(x1.toFixed(4)),
      Number(y1.toFixed(4)),
    ],
    tapCenter: [Number(tapX.toFixed(4)), Number(tapY.toFixed(4))],
    ocrLines: rows.map((r) => r.text),
    blocks,
  };
}

/**
 * Pure-TS deterministic card segmentation fallback when Python/OpenCV is unavailable
 * or for direct OCR block unit testing.
 */
export function segmentCardsFallback(
  platform: PhonePlatform,
  blocks: readonly PhoneOcrBlock[],
): PhoneSegmentedCard[] {
  const rows = groupBlocksIntoVisualRows(blocks);
  if (rows.length === 0) return [];

  // Filter out secondary filter pill rows right under the top bar (before first real card)
  const salaryRowCount = rows.filter((r) => r.hasSalary).length;

  if (platform !== "linkedin") {
    if (salaryRowCount === 0) return [];
    const groups: VisualRow[][] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!;
      if (row.hasSalary) {
        // Check if this salary row only contains a right-side salary token while the left-side title
        // was placed on the immediately preceding row due to slight vertical offset
        const strippedSalary = cleanWhitespace(row.text.replace(SALARY_EXACT_OR_EMBEDDED_RE, ""));
        const prevGroup = groups.at(-1);
        if (
          !strippedSalary &&
          prevGroup &&
          prevGroup.length > 1 &&
          row.yTop - prevGroup.at(-1)!.yBottom <= 0.024
        ) {
          const orphanTitleRow = prevGroup.pop()!;
          groups.push([orphanTitleRow, row]);
        } else {
          groups.push([row]);
        }
      } else if (groups.length === 0) {
        // Check if this is a title row immediately preceding the first salary row
        const nextRow = rows[i + 1];
        if (
          nextRow?.hasSalary &&
          !cleanWhitespace(nextRow.text.replace(SALARY_EXACT_OR_EMBEDDED_RE, "")) &&
          nextRow.yTop - row.yBottom <= 0.025
        ) {
          groups.push([row, nextRow]);
          i += 1;
        }
      } else {
        groups.at(-1)!.push(row);
      }
    }
    return groups
      .filter((g) => g.length >= 1)
      .map((g, idx) => buildSegmentedCardFromRows(idx, g));
  }

  // LinkedIn segmentation: split on vertical gaps or post-footer transitions
  const groups: VisualRow[][] = [];
  let current: VisualRow[] = [];
  let sawFooterInCurrent = false;

  for (const row of rows) {
    const prev = current.at(-1);
    const gap = prev ? row.yTop - prev.yBottom : 0;
    const isFooter =
      row.blocks.some((b) => LINKEDIN_FOOTER_RE.test(b.text)) ||
      LINKEDIN_FOOTER_RE.test(row.text);

    if (
      current.length >= 2 &&
      (gap >= 0.034 || (sawFooterInCurrent && !isFooter && gap >= 0.012))
    ) {
      groups.push(current);
      current = [row];
      sawFooterInCurrent = isFooter;
    } else {
      current.push(row);
      if (isFooter) sawFooterInCurrent = true;
    }
  }
  if (current.length >= 2) {
    groups.push(current);
  } else if (current.length === 1 && groups.length > 0) {
    groups.at(-1)!.push(current[0]!);
  }

  const filteredGroups =
    salaryRowCount === 0
      ? groups.filter((g) => {
          const joined = g.map((r) => r.text).join(" ");
          if (FILE_OR_SYSTEM_NOISE_RE.test(joined)) return false;
          return g.some(
            (r) =>
              GLOBAL_LOCATION_RE.test(r.text) ||
              LINKEDIN_FOOTER_RE.test(r.text) ||
              r.blocks.some((b) => GLOBAL_LOCATION_RE.test(b.text) || LINKEDIN_FOOTER_RE.test(b.text)),
          );
        })
      : groups.filter((g) => !FILE_OR_SYSTEM_NOISE_RE.test(g.map((r) => r.text).join(" ")));

  return filteredGroups.map((g, idx) => buildSegmentedCardFromRows(idx, g));
}

export const FOREIGN_PAY_CURRENCY = /美元|美金|港币|港幣|港元|日元|欧元|英镑|澳元|加元|新币|新台币|US\$|HK\$|[€£$]|(?:(?<![a-z])|(?<=\dk))(?:USD|HKD|SGD|EUR|GBP|JPY|AUD|CAD|TWD)(?![a-z])/iu;
const payPrefix = new RegExp("(?:年薪|年包|日薪|周薪|时薪|月薪|人民币|" + FOREIGN_PAY_CURRENCY.source + ")\\s*$", "iu");
const paySuffix = new RegExp("^\\s*(?:" + FOREIGN_PAY_CURRENCY.source + "|年薪|年包|日薪|时薪|周薪|每年|每天|每周|每小时|per\\s+(?:annum|year|week|day|hour)\\b)", "iu");

export function extractSalaryFromText(text: string): { salary?: string; rest: string } {
  const match = text.match(SALARY_EXACT_OR_EMBEDDED_RE);
  if (!match) return { rest: cleanWhitespace(text) };
  const start = match.index ?? 0;
  const end = start + match[0].length;
  // OCR can place a currency or an annual/daily label alongside a K range.
  // Retain the qualifier so a later monthly filter cannot see only “25–35K”.
  const prefix = text.slice(0, start).match(payPrefix)?.[0]
    ?? (match[0].startsWith("$") ? text.slice(0, start).match(/(?:HK|US)$/iu)?.[0] : undefined) ?? "";
  const suffix = text.slice(end).match(paySuffix)?.[0] ?? "";
  const salary = cleanWhitespace(prefix + match[0] + suffix).replace(/\s*[-–—]\s*(\d{1,2}\s*薪)/u, "·$1");
  const rest = cleanWhitespace(text.slice(0, start - prefix.length) + " " + text.slice(end + suffix.length));
  return { salary, rest };
}

function splitCompanyAndMetaTokens(rawLine: string): {
  company: string;
  extraTags: string[];
} {
  const tokens = rawLine.split(/\s+/u).map((t) => t.trim()).filter(Boolean);
  if (tokens.length <= 1) {
    return { company: cleanWhitespace(rawLine), extraTags: [] };
  }
  const extraTags: string[] = [];
  const companyTokens: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i]!;
    if (
      companyTokens.length > 0 &&
      (COMPANY_FINANCING_RE.test(tok) ||
        COMPANY_SCALE_RE.test(tok) ||
        COMPANY_OWNERSHIP_RE.test(tok) ||
        /^\d{1,3}%$/u.test(tok))
    ) {
      extraTags.push(tok);
    } else {
      companyTokens.push(tok);
    }
  }
  const company = cleanWhitespace(companyTokens.join(" ")) || cleanWhitespace(rawLine);
  return { company, extraTags };
}

function cleanLocationText(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = cleanWhitespace(
    raw
      .replace(
        /(?:今日活[跃跌]|刚刚活跃|本周活跃|本月活跃|回复率高|\d+\s*分钟前回复|今日回复\d*次|刚刚回复|超快回复)/gu,
        " ",
      )
      .replace(/(?:公交|地铁|骑行|驾车)\s*\d+\s*(?:分钟|小时)/gu, " ")
      .replace(/(?:\s+[xX]|(?<=[\u4e00-\u9fa5])[xX]|[×✕✖])+$/u, ""),
  );
  return cleaned || undefined;
}

function looksLikeLocationToken(text: string, platform: PhonePlatform): boolean {
  const t = cleanWhitespace(text);
  if (!t || t.length > 64) return false;
  if (COMPANY_INDICATOR_RE.test(t) && !/\((?:Hybrid|Remote|On-site|混合办公|远程办公)\)/i.test(t)) {
    return false;
  }
  const overseas = /^(?:新加坡|日本|东京|東京|美国|英国|澳大利亚|加拿大|德国|澳門|台湾|臺灣|臺北|澳门|海外|境外)(?:$|[·•\s-])/u;
  if (overseas.test(t)) return true;
  if (platform === "linkedin") return GLOBAL_LOCATION_RE.test(t) || DOMESTIC_CITY_OR_DISTRICT_RE.test(t);
  return DOMESTIC_CITY_OR_DISTRICT_RE.test(t) || GLOBAL_LOCATION_RE.test(t);
}

// Apple Vision may merge both columns of the footer into a single token.
// Apply the same split to older saved cards when they are explicitly reviewed.
export function splitRecruiterFooter(raw: string, platform: PhonePlatform) {
  const match = raw.trim().match(
    /^([\p{L}]{1,12}\s*[·•．.]\s*(?:Recruiter|HR[A-Za-z]*|(?:招聘|猎头|人事|人力资源)[\p{Script=Han}]*|顾问|总监|经理|主管|专家|负责人)|[\p{Script=Han}]{1,3}(?:先生|女士))\s+(.+)$/iu,
  );
  if (!match || !looksLikeLocationToken(match[2]!, platform)) return;
  return { recruiter: cleanWhitespace(match[1]!), location: cleanWhitespace(match[2]!) };
}

function parseSingleSegmentedCard(
  platform: PhonePlatform,
  card: PhoneSegmentedCard,
  screenshotHash: string,
  capturedAt: string,
): PhoneCollectedJob | null {
  const rows =
    card.blocks.length > 0
      ? groupBlocksIntoVisualRows(card.blocks)
      : card.ocrLines
          .map((line, idx) => ({
            yCenter: 0.2 + idx * 0.04,
            yTop: 0.19 + idx * 0.04,
            yBottom: 0.21 + idx * 0.04,
            blocks: [
              {
                id: idx + 1,
                text: cleanWhitespace(line),
                confidence: 0.95,
                bbox: [0.05, 0.19 + idx * 0.04, 0.95, 0.21 + idx * 0.04] as [
                  number,
                  number,
                  number,
                  number,
                ],
                center: [0.5, 0.2 + idx * 0.04] as [number, number],
              },
            ],
            text: cleanWhitespace(line),
            hasSalary: SALARY_EXACT_OR_EMBEDDED_RE.test(line),
          }))
          .filter((r) => Boolean(r.text));

  if (rows.length === 0) return null;

  const fullCardJoined = rows.map((r) => r.text).join(" ");
  if (FILE_OR_SYSTEM_NOISE_RE.test(fullCardJoined)) {
    return null;
  }

  let title = "";
  let salaryText: string | undefined;
  let company = "";
  let locationText: string | undefined;
  let experienceText: string | undefined;
  let educationText: string | undefined;
  let recruiterText: string | undefined;
  const tags: string[] = [];

  // ── LinkedIn specialized parser ────────────────────────────────────────────
  if (platform === "linkedin") {
    // Native segmentation can group a refresh prompt or a profile suggestion
    // into two lines. Neither is a title/employer pair, even if it has a title.
    if (rows.some(row => row.blocks.some(block =>
      /^(?:[+＋]\s*)?(?:关注|加关注|follow|connect|加为好友|刷新|refresh|出了点问题|请尝试刷新页面|something went wrong|please try refreshing the page)[。.!！]?$/iu.test(block.text.trim())
    ))) return null;
    const nonBadgeRows = rows.filter((r) => !LINKEDIN_FOOTER_RE.test(r.text));
    if (nonBadgeRows.length < 2) return null;

    const firstSalary = extractSalaryFromText(nonBadgeRows[0]!.text);
    title = firstSalary.rest || nonBadgeRows[0]!.text;
    if (firstSalary.salary) salaryText = firstSalary.salary;

    company = cleanWhitespace(nonBadgeRows[1]!.text.replace(/\s*[·•]\s*.*$/u, "")) || nonBadgeRows[1]!.text;

    for (let i = 2; i < rows.length; i += 1) {
      const rText = rows[i]!.text;
      const sal = extractSalaryFromText(rText);
      if (sal.salary && !salaryText) {
        salaryText = sal.salary;
        if (!sal.rest) continue;
      }
      if (!locationText && looksLikeLocationToken(rText, "linkedin")) {
        locationText = rText;
        const modeMatch = rText.match(/\((On-site|Hybrid|Remote|现场办公|混合办公|远程办公)\)/i);
        if (modeMatch?.[1]) tags.push(modeMatch[1]);
        continue;
      }
      for (const b of rows[i]!.blocks) {
        if (EXPERIENCE_RE.test(b.text) && !experienceText) {
          experienceText = b.text;
        } else if (EDUCATION_RE.test(b.text) && !educationText) {
          educationText = b.text;
        } else if (b.text && b.text.length <= 36) {
          tags.push(b.text);
        }
      }
    }
  } else {
    // ── Domestic platforms: BOSS直聘, 51JOB, 猎聘, 智联招聘 ──────────────────
    let titleEndRowIdx = 0;
    const firstRow = rows[0]!;
    const firstExtracted = extractSalaryFromText(firstRow.text);
    if (firstExtracted.salary) {
      salaryText = firstExtracted.salary;
    }
    title = firstExtracted.rest;

    // Handle wrapped title fragment on row 1 (e.g. "(MJ012919)" or second half of long title)
    if (rows.length > 1) {
      const secondRow = rows[1]!;
      const secondExtracted = extractSalaryFromText(secondRow.text);
      if (!salaryText && secondExtracted.salary) {
        salaryText = secondExtracted.salary;
        if (secondExtracted.rest && !title) {
          title = secondExtracted.rest;
        } else if (secondExtracted.rest && /^\([^)]+\)$|^【[^】]+】$/u.test(secondExtracted.rest)) {
          title = `${title} ${secondExtracted.rest}`.trim();
        }
        titleEndRowIdx = 1;
      } else if (
        secondRow.blocks.length === 1 &&
        /^\([A-Za-z0-9_-]{3,24}\)$/u.test(secondRow.text)
      ) {
        title = `${title} ${secondRow.text}`.trim();
        titleEndRowIdx = 1;
      }
    }

    // Clean standalone leading promotion badges from title
    title = cleanWhitespace(title.replace(/^(?:急聘|猎头|优选|置顶|代招)\s+/u, ""));

    const candidateCompanyLines: Array<{ rowIdx: number; company: string; extraTags: string[]; score: number }> = [];

    for (let rIdx = titleEndRowIdx + 1; rIdx < rows.length; rIdx += 1) {
      const row = rows[rIdx]!;
      const rowSalary = extractSalaryFromText(row.text);
      if (rowSalary.salary && !salaryText) {
        salaryText = rowSalary.salary;
        if (!rowSalary.rest) continue;
      }

      // Inspect individual blocks inside the row (critical when bottom row has Recruiter on left + Location on right!)
      let rowConsumedAsRecruiterOrLoc = false;
      if (row.blocks.length >= 2) {
        const leftText = row.blocks[0]!.text;
        const rightBlocksText = cleanWhitespace(row.blocks.slice(1).map((b) => b.text).join(" "));
        if (RECRUITER_RE.test(leftText) && looksLikeLocationToken(rightBlocksText, platform)) {
          if (!recruiterText) recruiterText = leftText;
          if (!locationText) locationText = rightBlocksText;
          continue;
        }
        // Check if right-most block(s) are location while left block is recruiter or company
        const lastBlock = row.blocks.at(-1)!;
        if (
          lastBlock.bbox[0] >= 0.52 &&
          looksLikeLocationToken(lastBlock.text, platform) &&
          !COMPANY_INDICATOR_RE.test(lastBlock.text)
        ) {
          const leftPart = cleanWhitespace(row.blocks.slice(0, -1).map((b) => b.text).join(" "));
          if (RECRUITER_RE.test(leftPart)) {
            if (!recruiterText) recruiterText = leftPart;
            if (!locationText) locationText = lastBlock.text;
            continue;
          }
          // Check 2 right-side location tokens like "浦东新区" "临港" alongside left recruiter "崔女士·Recruiter"
          if (row.blocks.length >= 3 && RECRUITER_RE.test(row.blocks[0]!.text)) {
            const locCandidate = cleanWhitespace(row.blocks.slice(1).map((b) => b.text).join(" "));
            if (looksLikeLocationToken(locCandidate, platform)) {
              if (!recruiterText) recruiterText = row.blocks[0]!.text;
              if (!locationText) locationText = locCandidate;
              continue;
            }
          }
        }
      }

      const footer = splitRecruiterFooter(row.text, platform);
      if (footer) {
        recruiterText ||= footer.recruiter;
        locationText ||= footer.location;
        continue;
      }

      if (RECRUITER_RE.test(row.text)) {
        if (!recruiterText) recruiterText = row.text;
        continue;
      }

      // Check if row contains experience/education pills or pipe-separated metadata (e.g. "苏州·工业园区 | 3-5年 | 本科")
      const rowSubTokens = row.blocks.flatMap((b) => {
        const parts = b.text
          .split(/\s*[|｜]\s*|\s{2,}/u)
          .map((s) => s.trim())
          .filter(Boolean);
        return parts.length > 1 ? parts : [b.text];
      });
      const rowHasExpOrEdu = rowSubTokens.some(
        (tok) => EXPERIENCE_RE.test(tok) || EDUCATION_RE.test(tok),
      );

      // Check if row is purely short skill/exp/edu tags
      const allBlocksAreTagsOrMeta =
        rowHasExpOrEdu ||
        (row.blocks.length >= 1 &&
          row.blocks.every((b) => {
            const bt = b.text;
            return (
              EXPERIENCE_RE.test(bt) ||
              EDUCATION_RE.test(bt) ||
              (bt.length <= 14 &&
                !COMPANY_INDICATOR_RE.test(bt) &&
                !COMPANY_FINANCING_RE.test(bt) &&
                !COMPANY_SCALE_RE.test(bt) &&
                !looksLikeLocationToken(bt, platform))
            );
          }));

      // Score as a company candidate (never treat exp/edu tag rows as company names!)
      const splitComp = splitCompanyAndMetaTokens(row.text);
      let companyScore = 0;
      if (!rowHasExpOrEdu) {
        if (COMPANY_INDICATOR_RE.test(splitComp.company)) companyScore += 4;
        if (splitComp.extraTags.length > 0) companyScore += 3;
        if (
          !allBlocksAreTagsOrMeta &&
          !RECRUITER_RE.test(row.text) &&
          !looksLikeLocationToken(row.text, platform) &&
          splitComp.company.length >= 2 &&
          splitComp.company.length <= 42
        ) {
          companyScore += 1;
        }
      }

      if (companyScore >= 3) {
        candidateCompanyLines.push({
          rowIdx: rIdx,
          company: splitComp.company,
          extraTags: splitComp.extraTags,
          score: companyScore,
        });
        continue;
      }

      if (
        !rowHasExpOrEdu &&
        rowSubTokens.length === row.blocks.length &&
        looksLikeLocationToken(row.text, platform) &&
        !COMPANY_INDICATOR_RE.test(row.text)
      ) {
        if (!locationText) {
          locationText = row.text;
          rowConsumedAsRecruiterOrLoc = true;
        }
      }
      if (rowConsumedAsRecruiterOrLoc) continue;

      if (
        !rowHasExpOrEdu &&
        companyScore >= 1 &&
        candidateCompanyLines.length === 0 &&
        rIdx <= titleEndRowIdx + 2
      ) {
        candidateCompanyLines.push({
          rowIdx: rIdx,
          company: splitComp.company,
          extraTags: splitComp.extraTags,
          score: companyScore,
        });
      }

      // Extract experience, education, location, and skill tags from sub-tokens
      for (const tok of rowSubTokens) {
        if (EXPERIENCE_RE.test(tok)) {
          if (!experienceText) experienceText = tok;
        } else if (EDUCATION_RE.test(tok)) {
          if (!educationText) educationText = tok;
        } else if (
          !locationText &&
          looksLikeLocationToken(tok, platform) &&
          !COMPANY_INDICATOR_RE.test(tok)
        ) {
          locationText = tok;
        } else if (
          tok &&
          tok.length <= 24 &&
          !SALARY_EXACT_OR_EMBEDDED_RE.test(tok) &&
          !RECRUITER_RE.test(tok)
        ) {
          tags.push(tok);
        }
      }
    }

    if (candidateCompanyLines.length > 0) {
      candidateCompanyLines.sort((a, b) => b.score - a.score || a.rowIdx - b.rowIdx);
      const best = candidateCompanyLines[0]!;
      company = best.company;
      // Remove company tokens that may have been pushed as low-confidence tags
      const filtered = tags.filter((t) => t !== company && !best.company.includes(t));
      tags.length = 0;
      tags.push(...filtered, ...best.extraTags);
    }
  }

  title = cleanWhitespace(
    title.replace(
      /(?:(?:^|\s)[-·•*×xX–—]?|[-·•*×xX–—])\s*\d{1,2}\s*薪(?=\s|$|[)）】\].,，。;；])/gu,
      " ",
    ),
  );
  company = cleanWhitespace(company);
  locationText = cleanLocationText(locationText);
  const footer = locationText && splitRecruiterFooter(locationText, platform);
  if (footer) {
    recruiterText ||= footer.recruiter;
    locationText = footer.location;
  }
  if (!title || title.length < 3 || !company) return null;
  if (
    RECRUITER_RE.test(title) ||
    /[•·]\s*(?:Recruiter|HR|猎头|猫头|顾问|人事|经理|总监)/iu.test(title) ||
    /猫头/u.test(title)
  ) {
    return null;
  }
  const cleanedTitleAsLoc = cleanLocationText(title);
  if (
    cleanedTitleAsLoc &&
    looksLikeLocationToken(cleanedTitleAsLoc, platform) &&
    !/(?:工程师|架构师|开发|专家|算法|研发|测试|运维|设计师|分析师|实习生|专员|程序员|engineer|developer|architect|scientist|designer|analyst|specialist|intern|technician)/iu.test(
      cleanedTitleAsLoc,
    )
  ) {
    return null;
  }
  if (platform !== "linkedin" && !salaryText) return null;

  const uniqueTags = [
    ...new Set(
      tags
        .map(cleanWhitespace)
        .filter(
          (t) =>
            Boolean(t) &&
            t !== title &&
            t !== company &&
            t !== salaryText &&
            t !== locationText &&
            t !== recruiterText &&
            !CHROME_NOISE_EXACT_RE.test(t),
        ),
    ),
  ].slice(0, 16);

  // Build clean, truthful cardText guaranteed to include all disclosed structured fields
  const rawLines = rows.map((r) => r.text).filter(Boolean);
  const ensuredParts = [title, salaryText, company, locationText, experienceText, educationText, recruiterText].filter(
    (part): part is string => Boolean(part),
  );
  let cardText = rawLines.join("\n");
  for (const part of ensuredParts) {
    if (!cardText.includes(part)) {
      cardText = `${cardText}\n${part}`.trim();
    }
  }

  return {
    id: buildPhoneCollectedJobId(platform, title, company, locationText),
    platform,
    platformName: PHONE_PLATFORM_NAMES[platform],
    title,
    company,
    ...(salaryText ? { salaryText } : {}),
    ...(locationText ? { locationText } : {}),
    ...(experienceText ? { experienceText } : {}),
    ...(educationText ? { educationText } : {}),
    ...(recruiterText ? { recruiterText } : {}),
    tags: uniqueTags,
    cardText,
    screenshotHash,
    capturedAt,
    bbox: card.bbox,
    tapCenter: card.tapCenter,
  };
}

export function parsePhoneJobCards(
  platform: PhonePlatform,
  segmentedCards: readonly PhoneSegmentedCard[] | undefined,
  allBlocks: readonly PhoneOcrBlock[],
  screenshotHash: string,
  capturedAt: string,
): PhoneCollectedJob[] {
  const effectiveSegments =
    segmentedCards && segmentedCards.length > 0
      ? segmentedCards
      : segmentCardsFallback(platform, allBlocks);

  const jobs = new Map<string, PhoneCollectedJob>();
  const visibleRoles = new Map<string, Set<string>>();

  // Pick a deterministic base row for colliding Host IDs even if the list
  // changes order between scans. Restore screen order for display and taps.
  const positions = new Map<string, number>();
  const rows = effectiveSegments.flatMap((seg, index) => {
    const parsed = parseSingleSegmentedCard(platform, seg, screenshotHash, capturedAt);
    if (!parsed) return [];
    const key = [parsed.id, parsed.salaryText, parsed.recruiterText, parsed.experienceText, parsed.educationText].join("|");
    return [{ parsed, index, key }];
  });
  rows.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  for (const { parsed, index } of rows) {
    const { job } = reconcilePhoneJobEvidence(jobs, parsed);
    jobs.set(job.id, job);
    positions.set(job.id, Math.min(positions.get(job.id) ?? index, index));
    const role = normalizeJobDedupKey(platform, parsed.title, parsed.company);
    const ids = visibleRoles.get(role) ?? new Set<string>();
    ids.add(job.id);
    visibleRoles.set(role, ids);
  }

  // Detail navigation can reorder equal titles. If their locations cannot
  // disambiguate the rows, keep the list evidence and skip automatic taps.
  for (const ids of visibleRoles.values()) {
    if (ids.size < 2) continue;
    const group = [...ids].map(id => jobs.get(id)!);
    const places = new Set(group.map(job => job.locationText?.normalize("NFKC").replace(/[·•\s]/gu, "")));
    if (places.has(undefined) || places.size !== group.length) {
      for (const job of group) delete job.tapCenter;
    }
  }
  return [...jobs.values()].sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
}

const DETAIL_CHROME_EXACT_RE =
  /^(?:职位详情|岗位详情|详情|分享|举报|收藏|感兴趣|不感兴趣|立即沟通|继续沟通|投递简历|立即投递|一键投递|立即申请|申请职位|Easy\s+Apply|Apply|Save|Share|<|‹|返回|\d{1,2}:\d{2}|5G|4G|Wi-?Fi)$/iu;

const DETAIL_SECTION_HEADER_RE =
  /^(?:职位描述|岗位职责|工作职责|任职要求|任职资格|岗位要求|职位福利|福利待遇|工作地点|工作地址|公司介绍|工商信息|About\s+the\s+job|Responsibilities|Qualifications|Requirements|Benefits)$/iu;

export function extractJobDetailText(
  _platform: PhonePlatform,
  blocks: readonly PhoneOcrBlock[],
): string {
  if (!blocks.length) return "";

  const usable = blocks
    .map(normalizeBlockCoords)
    .filter((b) => {
      if (!b.text) return false;
      // Strip top status bar & bottom fixed apply/CTA action bar
      if (b.center[1] < 0.085 || b.center[1] > 0.895) return false;
      if (DETAIL_CHROME_EXACT_RE.test(b.text)) return false;
      if (isForbiddenWriteActionText(b.text).blocked) return false;
      return true;
    })
    .sort((a, b) => a.center[1] - b.center[1] || a.bbox[0] - b.bbox[0]);

  if (!usable.length) return "";

  const lines: string[] = [];
  let currentLineBlocks: PhoneOcrBlock[] = [];
  let currentY = usable[0]!.center[1];

  const flushLine = () => {
    if (!currentLineBlocks.length) return;
    currentLineBlocks.sort((a, b) => a.bbox[0] - b.bbox[0]);
    const text = cleanWhitespace(currentLineBlocks.map((b) => b.text).join(" "));
    if (text) {
      if (DETAIL_SECTION_HEADER_RE.test(text) && lines.length > 0) {
        lines.push("");
      }
      lines.push(text);
    }
    currentLineBlocks = [];
  };

  for (const block of usable) {
    if (currentLineBlocks.length > 0 && Math.abs(block.center[1] - currentY) > 0.018) {
      flushLine();
    }
    currentLineBlocks.push(block);
    currentY =
      currentLineBlocks.reduce((acc, item) => acc + item.center[1], 0) /
      currentLineBlocks.length;
  }
  flushLine();

  return lines.join("\n").trim();
}
