import {
  findPlatformByAndroidPackage,
  PHONE_APP_CATALOG,
} from "./app-catalog.js";
import type { PhoneDriver } from "./driver.js";
import {
  detectHumanGateFromBlocks,
  isForbiddenWriteActionText,
} from "./platform-parsers.js";
import {
  PHONE_PLATFORM_NAMES,
  PHONE_PLATFORMS,
  type PhoneActionTraceEntry,
  type PhoneAppDiscoveryOptions,
  type PhoneAppDiscoveryResult,
  type PhoneAppInstallState,
  type PhoneAppLaunchOptions,
  type PhoneAppLaunchResult,
  type PhoneAppSearchOptions,
  type PhoneAppSearchResult,
  type PhoneCollectPhase,
  type PhoneDeviceType,
  type PhoneDiscoveredApp,
  type PhoneHumanGate,
  type PhoneObserveResult,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhoneScreenState,
  type PhoneVisionModelSettings,
} from "./types.js";
import type { PhoneVisionAdvisor } from "./vision-advisor.js";

const BENIGN_DISMISS_BTN_RE =
  /^(?:跳过(?:\s*\d+\s*s?)?|跳过广告|稍后再说|以后再说|暂不更新|下次再说|暂不允许|不允许|拒绝|我知道了|知道了|关闭|残忍拒绝|暂不开启|暂不设置|暂不切换|取消切换|不用了|下次吧|skip(?:\s*\d+\s*s?)?|not\s+now|later|dismiss|no\s+thanks|don'?t\s+allow)$/iu;

const SKIP_SPLASH_RE = /^(?:跳过(?:\s*\d+\s*s?)?|跳过广告|skip(?:\s*\d+\s*s?)?)$/iu;

const BENIGN_MODAL_CUE_RE =
  /新版本|版本更新|发现新版本|立即更新|升级|开启通知|推送通知|通知权限|定位权限|位置权限|开启定位|切换城市|当前定位|青少年模式|个性化推荐|权限|广告|倒计时|允许.*发送|允许.*访问|更新提示|开启消息通知|隐私政策摘要|update\s+available|new\s+version|notifications?|would\s+like\s+to\s+send|allow\s+.+\s+to\s+use/iu;

const SPOTLIGHT_SECTION_RE =
  /^(?:最佳搜索结果|最佳匹配|top\s+hit|建议|siri\s*建议|siri\s+suggestions?|在\s*app\s*中搜索|搜索\s*app\s*store|在\s*app\s*store\s*中搜索|显示更多结果|search\s+web|网页搜索|来自\s*app\s*的建议|应用程序|applications)$/iu;

const SPOTLIGHT_STORE_SECTION_RE =
  /^(?:app\s*store|搜索\s*app\s*store|在\s*app\s*store\s*中搜索|在\s*app\s*中搜索|搜索[“"']?地图[”"']?|网页搜索|search\s+web|网页|web\s+results?)$/iu;

const SPOTLIGHT_SUGGESTION_SECTION_RE =
  /^(?:建议|siri\s*建议|siri\s+suggestions?|来自\s*app\s*的建议)$/iu;

const SPOTLIGHT_APP_SECTION_RE = /^(?:最佳搜索结果|最佳匹配|top\s+hit|应用程序|applications)$/iu;

const SPOTLIGHT_DOWNLOAD_BTN_RE =
  /^(?:获取|get|下载|云端下载|安装|install|重新下载)$/iu;

const SPOTLIGHT_OPEN_BTN_RE = /^(?:打开|open)$/iu;

const SPOTLIGHT_NON_APP_SECTION_RE =
  /^(?:备忘录|邮件|信息|文件|文稿|icloud(?:\s*云盘|\s*drive)?|日历|照片|词典|notes|mail|messages|files|documents|calendar|photos|dictionary)$/iu;

const SPOTLIGHT_NO_RESULTS_RE = /^(?:无结果|没有结果|no\s+results?)$/iu;

// Require em-dash '—'/'一' OR explicit '打开/Open' suffix so English hyphenated words on a wallpaper NEVER match!
const SPOTLIGHT_BOTTOM_BAR_HINT_RE =
  /^(?:[\u4e00-\u9fa5a-z0-9._+-]{1,28}\s*[—一]\s*(?:打开|open|[\u4e00-\u9fa5a-z0-9]{2,16})|.+\s*[—一-]\s*(?:打开|open))$/iu;

const PINYIN_CANDIDATE_BAR_RE = /^[12]\s*\S+/u;

const IOS_HOME_WIDGET_OR_APP_RE =
  /^(?:备忘录|电池|日历|今天无日程|照片|相册|facetime\s*通话|facetime|邮件|提醒事项|天气|时钟|设置|app\s*store|safari|safari\s*浏览器|健康|地图|文件|信息|电话|相机|音乐|播客|钱包|快捷指令|图书|股市|查找|家庭|语音备忘录|计算器|指南针|测量|翻译|无边记|notes|battery|calendar|no\s+events\s+today|photos|mail|reminders|weather|clock|settings|health|maps|files|messages|phone|camera|music)$/iu;

const JOB_DETAIL_HEADING_RE =
  /^(?:职位描述|岗位职责|任职要求|职位信息|职责描述|工作地点|上班地址|职位详情|岗位要求|about\s+the\s+job|job\s+description|responsibilities|qualifications)$/iu;

const JOB_DETAIL_BOTTOM_CTA_RE =
  /^(?:立即沟通|继续沟通|投递简历|立即投递|一键投递|立即申请|申请职位|打招呼|聊一聊|easy\s+apply|apply\s+now)$/iu;

const SEARCH_INPUT_CUE_RE =
  /^(?:历史搜索|热门搜索|最近搜索|搜索历史|猜你想搜|大家都在搜|清空历史|recent\s+searches?|popular\s+searches?|try\s+searching\s+for)$/iu;

const WRONG_TAB_MESSAGE_CUE_RE =
  /^(?:新招呼|未读|沟通中|看过我|对我感兴趣|全部消息|全部聊天|聊天|互动|messaging|focused|other)$/iu;

const WRONG_TAB_PROFILE_CUE_RE =
  /^(?:在线简历|附件简历|沟通过|待面试|已投递|我的收藏|求职意向|我的简历|个人中心|简历刷新|求职助手|view\s+profile|my\s+items)$/iu;

const WRONG_TAB_FEED_CUE_RE =
  /^(?:start\s+a\s+post|invitations?|manage\s+my\s+network|comment|repost|like|发动态|关注的人|推荐动态)$/iu;

const STATUS_BAR_NOISE_RE =
  /^(?:\d{1,2}:\d{2}|5G|4G|LTE|Wi-?Fi|\d{1,3}%|[×xX✕✖]|<|‹|›|\.\.\.|•••|取消|cancel|搜索|search|筛选|推荐|附近|最新|综合|全部|位置|城市|薪资|经验|学历)$/iu;

const SALARY_CUE_RE =
  /(?:\d{1,3}(?:\.\d)?\s*[-–—~至]\s*\d{1,3}(?:\.\d)?\s*(?:[Kk](?![Bb]\b)|[万Ww])|¥\s*\d|\$\s*\d{2,3}(?:[Kk](?![Bb]\b))?|面议)/iu;

const HOME_LIBRARY_RE = /^(?:app\s*资源库|app\s*library)$/iu;

const IOS_JIGGLE_EDIT_RE = /^(?:编辑|edit)$/iu;
const IOS_JIGGLE_DONE_RE = /^(?:完成|done)$/iu;
const MAX_HOME_SWEEP_PAGES = 16;

const CONTINUITY_RECONNECT_BTN_RE =
  /^(?:连接|重新连接|再试一次|重试|connect|reconnect|try\s+again)$/iu;

export interface VisibleHomeAppIcon {
  platform: PhonePlatform;
  matchedLabel: string;
  labelCenter: [number, number];
  iconCenter: [number, number];
}

export interface ScreenStateClassification {
  state: PhoneScreenState;
  detectedPlatform: PhonePlatform | null;
  humanGate: PhoneHumanGate | null;
  dismissTarget?: { text: string; center: [number, number] };
  jobTabTarget?: { text: string; center: [number, number] };
  searchBarTarget?: { text: string; center: [number, number] };
  submitSearchTarget?: { text: string; center: [number, number] };
  currentQueryText?: string;
  visibleAppIcons: VisibleHomeAppIcon[];
}

export interface IosSpotlightDiscoveryParse {
  installState: PhoneAppInstallState;
  authoritative?: boolean;
  matchedLabel?: string;
  tapCenter?: [number, number];
}

export interface PhoneNavigatorDeps {
  driver: PhoneDriver;
  visionAdvisor?: PhoneVisionAdvisor;
  sleep?: (ms: number) => Promise<void>;
  settleMs?: number;
  launchSettleMs?: number;
  searchSettleMs?: number;
  reconnectSettleMs?: number;
  now?: () => Date;
}

export interface PhoneNavigator {
  discoverApps(options?: PhoneAppDiscoveryOptions): Promise<PhoneAppDiscoveryResult>;
  launchApp(options: PhoneAppLaunchOptions): Promise<PhoneAppLaunchResult>;
  searchJobs(options: PhoneAppSearchOptions): Promise<PhoneAppSearchResult>;
}

function cleanText(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\s+/gu, " ").trim();
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function roundCoord(v: number): number {
  return Number(clamp(v, 0, 1).toFixed(4));
}

function hasBottomRecruitmentTabBar(blocks: readonly PhoneOcrBlock[]): boolean {
  const bottomTexts = blocks
    .filter((b) => b.center[1] >= 0.86)
    .map((b) => cleanText(b.text).toLowerCase())
    .filter(Boolean);
  if (bottomTexts.length < 2) return false;

  for (const platform of PHONE_PLATFORMS) {
    const entry = PHONE_APP_CATALOG[platform];
    const allTabs = [...entry.jobTabs, ...entry.wrongTabs].map((t) => t.toLowerCase());
    let hits = 0;
    for (const tab of allTabs) {
      if (bottomTexts.includes(tab)) hits += 1;
    }
    if (hits >= 2) return true;
  }
  return false;
}

const HOME_GRID_COL_CENTERS = [0.155, 0.385, 0.615, 0.845] as const;
const MAX_SWEEP_VLM_CALLS = 2;
const MAX_SWEEP_BUDGET_MS = 32_000;

function extractHomePageSignature(blocks: readonly PhoneOcrBlock[]): Set<string> {
  const sig = new Set<string>();
  for (const b of blocks) {
    if (b.center[1] < 0.12 || b.center[1] > 0.83) continue;
    const t = cleanText(b.text).toLowerCase();
    if (!t || t.length < 2 || t.length > 24 || STATUS_BAR_NOISE_RE.test(t)) continue;
    sig.add(t);
  }
  return sig;
}

function isSameHomePagePerceptually(
  prevSha: string,
  prevSig: ReadonlySet<string>,
  currObs: PhoneObserveResult,
): boolean {
  if (prevSha && currObs.sha256 && currObs.sha256 === prevSha) {
    return true;
  }
  if (prevSig.size < 4) return false;
  const currSig = extractHomePageSignature(currObs.blocks);
  if (currSig.size < 4) return false;
  let shared = 0;
  for (const tok of currSig) {
    if (prevSig.has(tok)) shared += 1;
  }
  const minSize = Math.min(prevSig.size, currSig.size);
  return shared / minSize >= 0.75;
}

function snapToHomeGridCol(x: number): number {
  let best: number = HOME_GRID_COL_CENTERS[0];
  let bestDist = Math.abs(x - best);
  for (let i = 1; i < HOME_GRID_COL_CENTERS.length; i += 1) {
    const d = Math.abs(x - HOME_GRID_COL_CENTERS[i]!);
    if (d < bestDist) {
      bestDist = d;
      best = HOME_GRID_COL_CENTERS[i]!;
    }
  }
  return best;
}

export function detectVisibleHomeAppIcons(blocks: readonly PhoneOcrBlock[]): VisibleHomeAppIcon[] {
  const found: VisibleHomeAppIcon[] = [];
  const seen = new Set<PhonePlatform>();

  // Pass 1: Direct single-block caption or in-icon text (width <= 0.34, length <= 28)
  for (const block of blocks) {
    const text = cleanText(block.text);
    const width = block.bbox[2] - block.bbox[0];
    if (!text || text.length > 28 || width > 0.36) continue;
    if (block.center[1] < 0.07 || block.center[1] > 0.96) continue;

    for (const platform of PHONE_PLATFORMS) {
      if (seen.has(platform)) continue;
      const entry = PHONE_APP_CATALOG[platform];
      if (entry.iconRegex.test(text)) {
        // Check if another block sits directly below at the same column (meaning `block` is ALREADY inside the icon face)
        const hasCaptionBelow = blocks.some(
          (other) =>
            other !== block &&
            Math.abs(other.center[0] - block.center[0]) <= 0.075 &&
            other.center[1] - block.center[1] >= 0.028 &&
            other.center[1] - block.center[1] <= 0.082,
        );
        seen.add(platform);
        found.push({
          platform,
          matchedLabel: text,
          labelCenter: [roundCoord(block.center[0]), roundCoord(block.center[1])],
          iconCenter: [
            roundCoord(clamp(block.center[0], 0.06, 0.94)),
            roundCoord(clamp(hasCaptionBelow ? block.center[1] : block.center[1] - 0.035, 0.06, 0.92)),
          ],
        });
      }
    }
  }

  // Pass 2: Vertically/horizontally split in-icon stacked tokens (e.g. "BOSS" + "直聘" inside teal icon,
  // "51" + "Job", "前程" + "无忧", "智联" + "招聘" when noisy wallpaper corrupts the white caption below!)
  const tileTokens = blocks.filter((b) => {
    const t = cleanText(b.text);
    const w = b.bbox[2] - b.bbox[0];
    return Boolean(t) && t.length <= 14 && w <= 0.26 && b.center[1] >= 0.08 && b.center[1] <= 0.92;
  });
  for (let i = 0; i < tileTokens.length; i += 1) {
    const a = tileTokens[i]!;
    const ta = cleanText(a.text);
    for (let j = i + 1; j < tileTokens.length; j += 1) {
      const b = tileTokens[j]!;
      const tb = cleanText(b.text);
      const dx = Math.abs(a.center[0] - b.center[0]);
      const dy = Math.abs(a.center[1] - b.center[1]);
      if (dx > 0.085 || dy > 0.075) continue;
      const topFirst = a.center[1] <= b.center[1] || (dy < 0.015 && a.center[0] <= b.center[0]);
      const combined = topFirst ? `${ta}${tb}` : `${tb}${ta}`;
      const combinedSpaced = topFirst ? `${ta} ${tb}` : `${tb} ${ta}`;
      for (const platform of PHONE_PLATFORMS) {
        if (seen.has(platform)) continue;
        const entry = PHONE_APP_CATALOG[platform];
        if (entry.iconRegex.test(combined) || entry.iconRegex.test(combinedSpaced)) {
          seen.add(platform);
          const avgX = 0.5 * (a.center[0] + b.center[0]);
          const avgY = 0.5 * (a.center[1] + b.center[1]);
          found.push({
            platform,
            matchedLabel: combinedSpaced,
            labelCenter: [roundCoord(avgX), roundCoord(avgY)],
            // Stacked pair is inside the icon graphic itself -> tap centroid directly!
            iconCenter: [
              roundCoord(clamp(avgX, 0.06, 0.94)),
              roundCoord(clamp(avgY, 0.06, 0.92)),
            ],
          });
        }
      }
    }
  }

  // Pass 3: Wallpaper-merged multi-column caption line (e.g. "联想 mead BOSS直聘 水印相机..." > 28 chars)
  const hasSalaryNoise = blocks.some((b) => SALARY_CUE_RE.test(cleanText(b.text)));
  if (!hasSalaryNoise) {
    for (const block of blocks) {
      const text = cleanText(block.text);
      if (!text || text.length <= 12 || text.length > 72) continue;
      if (block.center[1] < 0.14 || block.center[1] > 0.86) continue;
      for (const platform of PHONE_PLATFORMS) {
        if (seen.has(platform)) continue;
        const entry = PHONE_APP_CATALOG[platform];
        const m = text.match(entry.iconRegex);
        if (m && typeof m.index === "number") {
          const frac = clamp((m.index + m[0].length * 0.5) / Math.max(1, text.length), 0, 1);
          const rawX = block.bbox[0] + (block.bbox[2] - block.bbox[0]) * frac;
          const colX = block.bbox[2] - block.bbox[0] > 0.34 ? snapToHomeGridCol(rawX) : rawX;
          seen.add(platform);
          found.push({
            platform,
            matchedLabel: m[0],
            labelCenter: [roundCoord(colX), roundCoord(block.center[1])],
            iconCenter: [
              roundCoord(clamp(colX, 0.06, 0.94)),
              roundCoord(clamp(block.center[1] - 0.04, 0.06, 0.92)),
            ],
          });
        }
      }
    }
  }

  return found;
}

function looksLikeHomeScreen(blocks: readonly PhoneOcrBlock[]): boolean {
  if (!blocks.length) return false;
  if (hasBottomRecruitmentTabBar(blocks)) return false;

  const hasSpotlightOverlayCues = blocks.some((b) => {
    const t = cleanText(b.text);
    return (
      SPOTLIGHT_SECTION_RE.test(t) ||
      SPOTLIGHT_STORE_SECTION_RE.test(t) ||
      SPOTLIGHT_DOWNLOAD_BTN_RE.test(t) ||
      SPOTLIGHT_NO_RESULTS_RE.test(t) ||
      (/^(?:取消|cancel)$/iu.test(t) && (b.center[1] < 0.25 || b.center[1] > 0.78)) ||
      (b.center[1] >= 0.84 && (SPOTLIGHT_BOTTOM_BAR_HINT_RE.test(t) || PINYIN_CANDIDATE_BAR_RE.test(t)))
    );
  });

  // 1. Explicit App Library indicator
  if (blocks.some((b) => HOME_LIBRARY_RE.test(cleanText(b.text)))) {
    return true;
  }

  // 2. iOS bottom centered Search pill ("搜索" / "Search" at y in [0.76..0.88], x in [0.35..0.65])
  const hasIosHomeSearchPill = blocks.some((b) => {
    const t = cleanText(b.text);
    return (
      /^(?:搜索|search)$/iu.test(t) &&
      b.center[1] >= 0.76 &&
      b.center[1] <= 0.88 &&
      b.center[0] >= 0.35 &&
      b.center[0] <= 0.65
    );
  });
  if (hasIosHomeSearchPill && !hasSpotlightOverlayCues) {
    return true;
  }

  // 3. Widget-heavy iOS Home Screen (>= 3 distinct iOS system widget/icon labels without Spotlight or salary cues)
  if (!hasSpotlightOverlayCues) {
    const matchedSystemLabels = new Set<string>();
    for (const b of blocks) {
      const t = cleanText(b.text);
      if (IOS_HOME_WIDGET_OR_APP_RE.test(t)) {
        matchedSystemLabels.add(t.toLowerCase());
      }
    }
    const salaryCount = blocks.filter((b) => SALARY_CUE_RE.test(cleanText(b.text))).length;
    if (matchedSystemLabels.size >= 3 && salaryCount === 0) {
      return true;
    }
  }

  // 4. Multi-column grid of >= 6 short app icon labels across >= 3 horizontal columns
  if (!hasSpotlightOverlayCues) {
    const iconCandidates = blocks.filter((b) => {
      const t = cleanText(b.text);
      if (!t || t.length > 16) return false;
      if (b.center[1] < 0.08 || b.center[1] > 0.88) return false;
      if (STATUS_BAR_NOISE_RE.test(t)) return false;
      if (SALARY_CUE_RE.test(t)) return false;
      return true;
    });
    if (iconCandidates.length >= 6) {
      const columns = new Set(iconCandidates.map((b) => Math.min(3, Math.floor(b.center[0] * 4))));
      if (columns.size >= 3) {
        // Ensure it is not a job list full of tags/salaries
        const salaryCount = blocks.filter((b) => SALARY_CUE_RE.test(cleanText(b.text))).length;
        if (salaryCount === 0) {
          return true;
        }
      }
    }
  }

  return false;
}

export function isIosHomeJiggleMode(blocks: readonly PhoneOcrBlock[]): boolean {
  if (!blocks.length) return false;
  const hasTopLeftEdit = blocks.some(
    (b) =>
      b.center[1] < 0.14 &&
      b.center[0] < 0.35 &&
      IOS_JIGGLE_EDIT_RE.test(cleanText(b.text)),
  );
  if (!hasTopLeftEdit) return false;
  return blocks.some(
    (b) =>
      b.center[1] < 0.14 &&
      b.center[0] > 0.65 &&
      IOS_JIGGLE_DONE_RE.test(cleanText(b.text)),
  );
}

export function isSpotlightOpen(blocks: readonly PhoneOcrBlock[]): boolean {
  if (!blocks.length) return false;
  if (hasBottomRecruitmentTabBar(blocks)) return false;

  if (blocks.some((b) => SPOTLIGHT_SECTION_RE.test(cleanText(b.text)))) {
    return true;
  }

  const hasStoreDownloadOrEmpty = blocks.some((b) => {
    const t = cleanText(b.text);
    return (
      SPOTLIGHT_STORE_SECTION_RE.test(t) ||
      SPOTLIGHT_DOWNLOAD_BTN_RE.test(t) ||
      SPOTLIGHT_NO_RESULTS_RE.test(t)
    );
  });
  if (hasStoreDownloadOrEmpty) {
    return true;
  }

  const hasInAppSearchCue = blocks.some((b) => SEARCH_INPUT_CUE_RE.test(cleanText(b.text)));
  if (hasInAppSearchCue || looksLikeHomeScreen(blocks)) {
    return false;
  }

  const hasSpotlightCancel = blocks.some(
    (b) =>
      /^(?:取消|cancel)$/iu.test(cleanText(b.text)) &&
      (b.center[1] < 0.25 || b.center[1] > 0.78),
  );
  if (hasSpotlightCancel) {
    return true;
  }

  // iOS 26 Spotlight bottom bar cues (y >= 0.84): empty '搜索'/'Search'/'Q', 'query — 打开', or Pinyin candidate bar
  const hasIos26SpotlightBottomCue = blocks.some((b) => {
    if (b.center[1] < 0.84) return false;
    const t = cleanText(b.text);
    return (
      /^(?:搜索|search|Q)$/iu.test(t) ||
      SPOTLIGHT_BOTTOM_BAR_HINT_RE.test(t) ||
      PINYIN_CANDIDATE_BAR_RE.test(t)
    );
  });
  if (hasIos26SpotlightBottomCue) {
    return true;
  }

  return false;
}

function hasPinyinCandidateBar(blocks: readonly PhoneOcrBlock[]): boolean {
  return blocks.some(
    (b) =>
      b.center[1] >= 0.83 &&
      b.center[1] <= 0.91 &&
      PINYIN_CANDIDATE_BAR_RE.test(cleanText(b.text)),
  );
}

export function detectForegroundPlatform(
  blocks: readonly PhoneOcrBlock[],
  targetPlatformHint?: PhonePlatform,
): PhonePlatform | null {
  if (!blocks.length) return null;

  const isHome = looksLikeHomeScreen(blocks);
  const bottomBlocks = blocks.filter((b) => b.center[1] >= 0.86);
  const bottomTexts = bottomBlocks.map((b) => cleanText(b.text).toLowerCase()).filter(Boolean);
  const topBlocks = blocks.filter((b) => b.center[1] <= 0.16);
  const chipBlocks = blocks.filter((b) => b.center[1] >= 0.06 && b.center[1] <= 0.17);
  const chipTexts = chipBlocks.map((b) => cleanText(b.text).toLowerCase());
  const fullJoined = blocks.map((b) => cleanText(b.text)).join(" ");

  let bestPlatform: PhonePlatform | null = null;
  let bestScore = 0;

  for (const platform of PHONE_PLATFORMS) {
    const entry = PHONE_APP_CATALOG[platform];
    let score = 0;

    // 1. Bottom navigation tab bar fingerprint
    const allTabs = [...entry.jobTabs, ...entry.wrongTabs].map((t) => t.toLowerCase());
    let tabHits = 0;
    for (const tab of allTabs) {
      if (bottomTexts.includes(tab)) tabHits += 1;
    }
    if (tabHits >= 2) {
      score += tabHits * 3;
    }
    for (const uniq of entry.inAppUniqueTabs) {
      if (bottomTexts.includes(uniq.toLowerCase())) {
        score += 5;
      }
    }

    // 2. Top header brand fingerprint (only when not on Home Screen)
    if (!isHome) {
      if (topBlocks.some((b) => entry.inAppBrandRegex.test(cleanText(b.text)))) {
        score += 6;
      }
    }

    // 3. Platform-specific in-app content signals (when not on Home Screen)
    if (!isHome) {
      let chipHits = 0;
      for (const chip of entry.inAppFilterChips) {
        if (chipTexts.includes(chip.toLowerCase())) chipHits += 1;
      }
      if (chipHits >= 2 && (tabHits >= 1 || topBlocks.length > 0)) {
        score += 2;
      }
      if (platform === "linkedin" && /\b(?:Easy\s+Apply|Actively\s+recruiting|My\s+Network|Top\s+job\s+picks)\b/i.test(fullJoined)) {
        score += 6;
      }
      if (platform === "boss" && /BOSS直聘/i.test(fullJoined) && (tabHits >= 1 || /推荐|职位描述|立即沟通/.test(fullJoined))) {
        score += 4;
      }
      if (platform === "51job" && /前程无忧|51\s*job/i.test(fullJoined) && (tabHits >= 1 || /职位信息|立即申请/.test(fullJoined))) {
        score += 4;
      }
      if (platform === "liepin" && /猎聘/i.test(fullJoined) && (tabHits >= 1 || /猎头顾问|职责描述/.test(fullJoined))) {
        score += 4;
      }
      if (platform === "zhaopin" && /智联招聘/i.test(fullJoined) && (tabHits >= 1 || /智联|立即投递/.test(fullJoined))) {
        score += 4;
      }
    }

    // Small tie-breaker for targetPlatformHint when two domestic apps share generic tabs
    const adjustedScore =
      score > 0 && targetPlatformHint === platform ? score + 0.5 : score;

    if (adjustedScore > bestScore && score >= 4) {
      bestScore = adjustedScore;
      bestPlatform = platform;
    }
  }

  return bestPlatform;
}

export function classifyScreenState(
  blocks: readonly PhoneOcrBlock[],
  targetPlatform?: PhonePlatform,
  parsedCardCount?: number,
): ScreenStateClassification {
  const visibleAppIcons = detectVisibleHomeAppIcons(blocks);

  // Priority 1: Hard HITL Human Gate / Device Locked
  const humanGate = detectHumanGateFromBlocks(blocks);
  if (humanGate) {
    return {
      state: humanGate.reason === "device_locked" ? "device_locked" : "human_gate",
      detectedPlatform: detectForegroundPlatform(blocks, targetPlatform),
      humanGate,
      visibleAppIcons,
    };
  }

  const detectedPlatform = detectForegroundPlatform(blocks, targetPlatform);
  const joinedText = blocks.map((b) => cleanText(b.text)).filter(Boolean).join(" ");

  // Priority 2: Benign Popup / Ad Splash / Update Modal (NEVER login/captcha/write-action)
  const topRightSkip = blocks.find((b) => {
    const t = cleanText(b.text);
    return (
      SKIP_SPLASH_RE.test(t) &&
      b.center[1] < 0.22 &&
      b.center[0] > 0.65 &&
      !isForbiddenWriteActionText(t).blocked
    );
  });
  if (topRightSkip) {
    return {
      state: "benign_popup",
      detectedPlatform,
      humanGate: null,
      dismissTarget: {
        text: cleanText(topRightSkip.text),
        center: [roundCoord(topRightSkip.center[0]), roundCoord(topRightSkip.center[1])],
      },
      visibleAppIcons,
    };
  }

  if (BENIGN_MODAL_CUE_RE.test(joinedText)) {
    const dismissBtn = blocks.find((b) => {
      const t = cleanText(b.text);
      return BENIGN_DISMISS_BTN_RE.test(t) && !isForbiddenWriteActionText(t).blocked;
    });
    if (dismissBtn) {
      return {
        state: "benign_popup",
        detectedPlatform,
        humanGate: null,
        dismissTarget: {
          text: cleanText(dismissBtn.text),
          center: [roundCoord(dismissBtn.center[0]), roundCoord(dismissBtn.center[1])],
        },
        visibleAppIcons,
      };
    }
  }

  // Priority 3: iOS Spotlight Search Overlay
  if (isSpotlightOpen(blocks)) {
    return {
      state: "spotlight_search",
      detectedPlatform: null,
      humanGate: null,
      visibleAppIcons,
    };
  }

  // Priority 4: Active Recruitment App
  const isHome = looksLikeHomeScreen(blocks);
  const effectivePlatform: PhonePlatform | null =
    detectedPlatform ??
    (!isHome && targetPlatform && (parsedCardCount ?? 0) > 0 ? targetPlatform : null);

  if (effectivePlatform) {
    if (targetPlatform && effectivePlatform !== targetPlatform) {
      return {
        state: "other_app",
        detectedPlatform: effectivePlatform,
        humanGate: null,
        visibleAppIcons,
      };
    }

    const catalog = PHONE_APP_CATALOG[effectivePlatform];
    const bottomBlocks = blocks.filter((b) => b.center[1] >= 0.86);
    const jobTabBlock = bottomBlocks.find((b) =>
      catalog.jobTabs.some((tab) => cleanText(b.text).toLowerCase() === tab.toLowerCase()),
    );
    const jobTabTarget = jobTabBlock
      ? {
          text: cleanText(jobTabBlock.text),
          center: [roundCoord(jobTabBlock.center[0]), roundCoord(jobTabBlock.center[1])] as [
            number,
            number,
          ],
        }
      : undefined;

    // 4a. Job Detail Page
    const hasDetailHeading = blocks.some((b) => JOB_DETAIL_HEADING_RE.test(cleanText(b.text)));
    const hasDetailBottomCta = blocks.some(
      (b) => b.center[1] >= 0.82 && JOB_DETAIL_BOTTOM_CTA_RE.test(cleanText(b.text)),
    );
    const salaryBlockCount = blocks.filter(
      (b) => b.center[1] >= 0.13 && b.center[1] <= 0.88 && SALARY_CUE_RE.test(cleanText(b.text)),
    ).length;
    if ((hasDetailHeading || hasDetailBottomCta) && (parsedCardCount ?? 0) <= 1 && salaryBlockCount <= 1) {
      return {
        state: "target_app_job_detail",
        detectedPlatform: effectivePlatform,
        humanGate: null,
        ...(jobTabTarget ? { jobTabTarget } : {}),
        visibleAppIcons,
      };
    }

    // 4b. Search Input Screen
    const hasSearchInputCue = blocks.some((b) => SEARCH_INPUT_CUE_RE.test(cleanText(b.text)));
    const topCancelBlock = blocks.find(
      (b) => b.center[1] < 0.18 && /^(?:取消|cancel)$/iu.test(cleanText(b.text)),
    );
    const topSubmitSearchBlock = blocks.find(
      (b) =>
        b.center[1] < 0.22 &&
        b.center[0] > 0.68 &&
        /^(?:搜索|search)$/iu.test(cleanText(b.text)),
    );
    const keyboardSubmitSearchBlock = blocks.find(
      (b) =>
        b.center[1] >= 0.84 &&
        b.center[0] >= 0.68 &&
        /^(?:搜索|search|前往|go)$/iu.test(cleanText(b.text)),
    );
    const effectiveSubmitBlock = topSubmitSearchBlock ?? keyboardSubmitSearchBlock;
    if (
      hasSearchInputCue ||
      ((topCancelBlock || topSubmitSearchBlock) &&
        (parsedCardCount ?? 0) === 0 &&
        salaryBlockCount === 0 &&
        !jobTabBlock)
    ) {
      const searchInputBox = blocks.find(
        (b) =>
          b.center[1] >= 0.04 &&
          b.center[1] <= 0.17 &&
          b.center[0] < 0.75 &&
          !STATUS_BAR_NOISE_RE.test(cleanText(b.text)),
      );
      return {
        state: "target_app_search_input",
        detectedPlatform: effectivePlatform,
        humanGate: null,
        ...(effectiveSubmitBlock
          ? {
              submitSearchTarget: {
                text: cleanText(effectiveSubmitBlock.text),
                center: [
                  roundCoord(effectiveSubmitBlock.center[0]),
                  roundCoord(effectiveSubmitBlock.center[1]),
                ] as [number, number],
              },
            }
          : {}),
        ...(searchInputBox
          ? {
              searchBarTarget: {
                text: cleanText(searchInputBox.text),
                center: [
                  roundCoord(searchInputBox.center[0]),
                  roundCoord(searchInputBox.center[1]),
                ] as [number, number],
              },
            }
          : {}),
        visibleAppIcons,
      };
    }

    // 4c. Wrong Tab (Message / Profile / Community / Feed while bottom job tab is visible)
    const topFilterChips = blocks.filter(
      (b) =>
        b.center[1] >= 0.05 &&
        b.center[1] <= 0.16 &&
        catalog.inAppFilterChips.some((c) => cleanText(b.text).toLowerCase() === c.toLowerCase()),
    );
    const topWrongTabHeader = blocks.find(
      (b) =>
        b.center[1] >= 0.04 &&
        b.center[1] <= 0.15 &&
        catalog.wrongTabs.some((t) => cleanText(b.text).toLowerCase() === t.toLowerCase()),
    );
    const hasMessageCues = blocks.some(
      (b) => b.center[1] >= 0.06 && b.center[1] <= 0.85 && WRONG_TAB_MESSAGE_CUE_RE.test(cleanText(b.text)),
    );
    const hasProfileCues = blocks.some(
      (b) => b.center[1] >= 0.06 && b.center[1] <= 0.85 && WRONG_TAB_PROFILE_CUE_RE.test(cleanText(b.text)),
    );
    const hasFeedCues = blocks.some(
      (b) => b.center[1] >= 0.06 && b.center[1] <= 0.85 && WRONG_TAB_FEED_CUE_RE.test(cleanText(b.text)),
    );

    if (
      (parsedCardCount ?? 0) === 0 &&
      salaryBlockCount === 0 &&
      topFilterChips.length === 0 &&
      (hasMessageCues || hasProfileCues || hasFeedCues || Boolean(topWrongTabHeader))
    ) {
      return {
        state: "target_app_wrong_tab",
        detectedPlatform: effectivePlatform,
        humanGate: null,
        ...(jobTabTarget ? { jobTabTarget } : {}),
        visibleAppIcons,
      };
    }

    // 4d. Target App Job List
    const topSearchPlaceholderBlock = blocks.find((b) => {
      if (b.center[1] < 0.04 || b.center[1] > 0.17) return false;
      const t = cleanText(b.text).toLowerCase();
      return (
        catalog.searchPlaceholders.some((p) => t.includes(p.toLowerCase())) ||
        t.includes("🔍")
      );
    });

    // Detect active search query displayed in top search bar (y in [0.05..0.145])
    const queryCandidate = blocks.find((b) => {
      if (b.center[1] < 0.05 || b.center[1] > 0.145) return false;
      if (b.center[0] < 0.08 || b.center[0] > 0.82) return false;
      const t = cleanText(b.text);
      if (!t || t.length < 2 || t.length > 48) return false;
      if (STATUS_BAR_NOISE_RE.test(t)) return false;
      if (catalog.inAppBrandRegex.test(t)) return false;
      if (catalog.searchPlaceholders.some((p) => t.toLowerCase().includes(p.toLowerCase()))) return false;
      if (catalog.inAppFilterChips.some((c) => t.toLowerCase() === c.toLowerCase())) return false;
      if ([...catalog.jobTabs, ...catalog.wrongTabs].some((tab) => t.toLowerCase() === tab.toLowerCase())) {
        return false;
      }
      return true;
    });

    const searchBarTarget = topSearchPlaceholderBlock
      ? {
          text: cleanText(topSearchPlaceholderBlock.text),
          center: [
            roundCoord(topSearchPlaceholderBlock.center[0]),
            roundCoord(topSearchPlaceholderBlock.center[1]),
          ] as [number, number],
        }
      : queryCandidate && !topFilterChips.length
        ? {
            text: cleanText(queryCandidate.text),
            center: [
              roundCoord(queryCandidate.center[0]),
              roundCoord(queryCandidate.center[1]),
            ] as [number, number],
          }
        : {
            text: "fallback-search",
            center: [catalog.fallbackSearchTap[0], catalog.fallbackSearchTap[1]] as [number, number],
          };

    return {
      state: "target_app_job_list",
      detectedPlatform: effectivePlatform,
      humanGate: null,
      ...(jobTabTarget ? { jobTabTarget } : {}),
      searchBarTarget,
      ...(queryCandidate ? { currentQueryText: cleanText(queryCandidate.text) } : {}),
      visibleAppIcons,
    };
  }

  // Priority 5: Home Screen
  if (isHome) {
    return {
      state: "home_screen",
      detectedPlatform: null,
      humanGate: null,
      visibleAppIcons,
    };
  }

  // Priority 6: Other App / Unknown
  return {
    state: blocks.length > 0 ? "other_app" : "unknown",
    detectedPlatform: null,
    humanGate: null,
    visibleAppIcons,
  };
}

export function parseIosSpotlightDiscovery(
  platform: PhonePlatform,
  blocks: readonly PhoneOcrBlock[],
): IosSpotlightDiscoveryParse {
  if (!isSpotlightOpen(blocks)) {
    return { installState: "unknown" };
  }

  const catalog = PHONE_APP_CATALOG[platform];

  // Locate App Store / Web Search boundary Y coordinate vs Siri Suggestions vs explicit Applications header
  let storeOnlySectionY = Number.POSITIVE_INFINITY;
  let suggestionSectionY = Number.POSITIVE_INFINITY;
  let appListSectionY = Number.POSITIVE_INFINITY;
  // Locate non-app Spotlight sections (备忘录, 邮件, 文件, 设置, etc.) so files/notes never masquerade as apps
  let nonAppSectionY = Number.POSITIVE_INFINITY;
  for (const b of blocks) {
    const t = cleanText(b.text);
    if (b.center[1] >= 0.13 && SPOTLIGHT_STORE_SECTION_RE.test(t)) {
      storeOnlySectionY = Math.min(storeOnlySectionY, b.center[1]);
    }
    if (b.center[1] >= 0.13 && SPOTLIGHT_SUGGESTION_SECTION_RE.test(t)) {
      suggestionSectionY = Math.min(suggestionSectionY, b.center[1]);
    }
    if (b.center[1] >= 0.13 && /^(?:应用程序|applications)$/iu.test(t)) {
      appListSectionY = Math.min(appListSectionY, b.center[1]);
    }
    if (b.center[1] >= 0.13 && SPOTLIGHT_NON_APP_SECTION_RE.test(t)) {
      nonAppSectionY = Math.min(nonAppSectionY, b.center[1]);
    }
  }
  const storeSectionY = Math.min(storeOnlySectionY, suggestionSectionY);
  const sectionCutoffY = Math.min(storeSectionY, nonAppSectionY);

  // Locate cancel button row so we never mistake the typed query inside the search bar for a Top Hit
  const cancelRows = blocks
    .filter((b) => /^(?:取消|cancel)$/iu.test(cleanText(b.text)))
    .map((b) => b.center[1]);

  // Locate App Store "获取" / "GET" / "下载" / "安装" rows
  const downloadRows = blocks
    .filter((b) => SPOTLIGHT_DOWNLOAD_BTN_RE.test(cleanText(b.text)))
    .map((b) => b.center[1]);

  // Locate Spotlight "打开" / "OPEN" buttons (high-confidence installed Top Hit signal)
  const openBtnBlocks = blocks.filter(
    (b) => b.center[1] >= 0.13 && b.center[1] <= 0.74 && SPOTLIGHT_OPEN_BTN_RE.test(cleanText(b.text)),
  );

  // Scan Top Hit / Application area y in [0.13..0.74]
  const sortedCandidates = blocks
    .filter((b) => b.center[1] >= 0.13 && b.center[1] <= 0.74)
    .sort((a, b) => a.center[1] - b.center[1] || a.center[0] - b.center[0]);

  // Pass 1: High-confidence match paired with an explicit "打开" / "OPEN" button on the same row (|dy| < 0.048)
  for (const block of sortedCandidates) {
    const t = cleanText(block.text);
    if (!t || !catalog.iconRegex.test(t)) continue;
    if (cancelRows.some((cy) => Math.abs(cy - block.center[1]) < 0.032)) continue;
    if (block.center[1] >= nonAppSectionY) continue;
    if (downloadRows.some((dy) => Math.abs(dy - block.center[1]) < 0.045)) continue;
    const sameRowOpenBtn = openBtnBlocks.find((ob) => Math.abs(ob.center[1] - block.center[1]) < 0.048);
    if (sameRowOpenBtn) {
      return {
        installState: "installed",
        authoritative: true,
        matchedLabel: t,
        tapCenter: [roundCoord(sameRowOpenBtn.center[0]), roundCoord(sameRowOpenBtn.center[1])],
      };
    }
  }

  // Pass 2: Installed Top Hit (above storeSectionY & nonAppSectionY) OR inside an explicit '应用程序/Applications' section!
  for (const block of sortedCandidates) {
    const t = cleanText(block.text);
    if (!t || !catalog.iconRegex.test(t)) continue;
    // Skip if on the exact same row as Cancel (input box text)
    if (cancelRows.some((cy) => Math.abs(cy - block.center[1]) < 0.032)) continue;
    const insideExplicitAppsSection =
      appListSectionY < Number.POSITIVE_INFINITY &&
      block.center[1] > appListSectionY &&
      block.center[1] < storeOnlySectionY &&
      block.center[1] < nonAppSectionY;
    if (!insideExplicitAppsSection && block.center[1] >= sectionCutoffY) continue;
    // Must NOT have a "获取"/"GET"/"下载"/"安装" button on the same visual row
    if (downloadRows.some((dy) => Math.abs(dy - block.center[1]) < 0.045)) continue;

    return {
      installState: "installed",
      authoritative: true,
      matchedLabel: t,
      tapCenter: [roundCoord(block.center[0]), roundCoord(block.center[1])],
    };
  }

  // Pass 3: iOS 26 bottom Spotlight action bar ('boss直聘 — 打开' / 'zhilianzhaopin 一 智联招聘' at y >= 0.88)
  const bottomBarMatch = blocks.find((b) => {
    if (b.center[1] < 0.88) return false;
    const t = cleanText(b.text);
    return SPOTLIGHT_BOTTOM_BAR_HINT_RE.test(t) && catalog.iconRegex.test(t);
  });
  if (bottomBarMatch) {
    const topHitMatch = sortedCandidates.find((b) => {
      const t = cleanText(b.text);
      return (
        b.center[1] >= 0.14 &&
        b.center[1] < nonAppSectionY &&
        catalog.iconRegex.test(t) &&
        !downloadRows.some((dy) => Math.abs(dy - b.center[1]) < 0.045)
      );
    });
    return {
      installState: "installed",
      authoritative: true,
      matchedLabel: topHitMatch ? cleanText(topHitMatch.text) : cleanText(bottomBarMatch.text),
      tapCenter: topHitMatch
        ? [roundCoord(topHitMatch.center[0]), roundCoord(topHitMatch.center[1])]
        : [0.19, 0.23],
    };
  }

  const hasNoResults = blocks.some((b) => SPOTLIGHT_NO_RESULTS_RE.test(cleanText(b.text)));
  const hasActiveSpotlightResults = blocks.some((b) => {
    const t = cleanText(b.text);
    return (
      b.center[1] >= 0.13 &&
      (SPOTLIGHT_APP_SECTION_RE.test(t) ||
        SPOTLIGHT_SUGGESTION_SECTION_RE.test(t) ||
        /^(?:在\s*app\s*中搜索|显示更多结果)$/iu.test(t))
    );
  });
  if (
    downloadRows.length > 0 ||
    storeSectionY < Number.POSITIVE_INFINITY ||
    nonAppSectionY < Number.POSITIVE_INFINITY ||
    hasActiveSpotlightResults ||
    hasNoResults
  ) {
    return {
      installState: "not_installed",
      authoritative: downloadRows.length > 0 || hasNoResults,
    };
  }

  return { installState: "unknown", authoritative: false };
}

export function createPhoneNavigator(deps: PhoneNavigatorDeps): PhoneNavigator {
  const { driver } = deps;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const settleMs = deps.settleMs ?? 280;
  const launchSettleMs = deps.launchSettleMs ?? 700;
  const searchSettleMs = deps.searchSettleMs ?? 700;
  const reconnectSettleMs = deps.reconnectSettleMs ?? 2200;
  const now = deps.now ?? (() => new Date());

  const makeTrace = (
    phase: PhoneCollectPhase,
    action: string,
    detail: string,
    ok: boolean,
  ): PhoneActionTraceEntry => ({
    at: now().toISOString(),
    phase,
    action,
    detail,
    ok,
  });

  const dismissBenignPopups = async (
    platform: PhonePlatform,
    deviceType: PhoneAppLaunchOptions["deviceType"],
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    initialObs?: Awaited<ReturnType<PhoneDriver["observe"]>>,
    maxDismiss = 2,
  ) => {
    let obs =
      initialObs ??
      (await driver.observe({
        platform,
        deviceType,
        serial,
      }));
    let cls = obs.ok
      ? classifyScreenState(obs.blocks, platform, obs.cards.length)
      : {
          state: "unknown" as PhoneScreenState,
          detectedPlatform: null,
          humanGate: null,
          visibleAppIcons: [],
        };

    for (let i = 0; i < maxDismiss; i += 1) {
      if (!obs.ok || cls.state !== "benign_popup" || !cls.dismissTarget) break;
      const tapRes = await driver.tap({
        x: cls.dismissTarget.center[0],
        y: cls.dismissTarget.center[1],
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          "dismissing_popup",
          "dismiss_benign_popup",
          `自动关闭弹窗「${cls.dismissTarget.text}」`,
          tapRes.ok,
        ),
      );
      if (!tapRes.ok) break;
      if (settleMs > 0) await sleep(settleMs);
      obs = await driver.observe({
        platform,
        deviceType,
        serial,
      });
      cls = obs.ok
        ? classifyScreenState(obs.blocks, platform, obs.cards.length)
        : {
            state: "unknown",
            detectedPlatform: null,
            humanGate: null,
            visibleAppIcons: [],
          };
    }

    return { obs, cls };
  };

  const tryReconnectContinuityIfEnded = async (
    obs: PhoneObserveResult,
    platform: PhonePlatform | undefined,
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
  ): Promise<PhoneObserveResult> => {
    if (deviceType !== "ios-continuity" || !obs.ok) return obs;
    const gate = detectHumanGateFromBlocks(obs.blocks);
    if (!gate || gate.reason !== "device_locked") return obs;

    const reconnectBtn = obs.blocks.find(
      (b) =>
        b.center[1] >= 0.5 &&
        b.center[1] <= 0.88 &&
        CONTINUITY_RECONNECT_BTN_RE.test(cleanText(b.text)),
    );
    if (!reconnectBtn) return obs;

    const tapRes = await driver.tap({
      x: roundCoord(reconnectBtn.center[0]),
      y: roundCoord(reconnectBtn.center[1]),
      deviceType,
      serial,
    });
    trace.push(
      makeTrace(
        "launching_app",
        "auto_reconnect_mirror",
        "检测到镜像已断开，自动点击「连接」恢复 iPhone 镜像",
        tapRes.ok,
      ),
    );
    if (!tapRes.ok) return obs;
    if (reconnectSettleMs > 0) await sleep(reconnectSettleMs);

    const reObs = await driver.observe({
      ...(platform ? { platform } : {}),
      deviceType,
      serial,
    });
    return reObs.ok ? reObs : obs;
  };

  const findJiggleDoneButton = (blocks: readonly PhoneOcrBlock[]): PhoneOcrBlock | undefined =>
    blocks.find(
      (b) =>
        b.center[1] < 0.14 &&
        b.center[0] > 0.65 &&
        IOS_JIGGLE_DONE_RE.test(cleanText(b.text)),
    );

  const exitJiggleModeIfNeeded = async (
    obs: PhoneObserveResult,
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    phase: PhoneCollectPhase,
    platform?: PhonePlatform,
    inPlaceOnly = false,
  ): Promise<PhoneObserveResult> => {
    if (deviceType !== "ios-continuity" || !obs.ok || !isIosHomeJiggleMode(obs.blocks)) {
      return obs;
    }

    // When sweeping Home Screen pages (page > 0), tapping top-right '完成/Done' exits Jiggle Mode IN PLACE
    // without jumping back to Page 1!
    const doneBtn = findJiggleDoneButton(obs.blocks);
    if (inPlaceOnly && doneBtn) {
      const doneTap = await driver.tap({
        x: roundCoord(doneBtn.center[0]),
        y: roundCoord(doneBtn.center[1]),
        deviceType,
        serial,
      });
      if (settleMs > 0) await sleep(Math.max(settleMs, 260));
      trace.push(
        makeTrace(
          phase,
          "exit_jiggle_mode",
          "检测到 iOS 主屏幕编辑抖动模式，已点击右上角「完成」原位退出",
          doneTap.ok,
        ),
      );
      const afterDone = await driver.observe({
        ...(platform ? { platform } : {}),
        deviceType,
        serial,
      });
      if (afterDone.ok && !isIosHomeJiggleMode(afterDone.blocks)) {
        return afterDone;
      }
      obs = afterDone.ok ? afterDone : obs;
    }

    const keyRes = await driver.key({ key: "home", deviceType, serial });
    if (settleMs > 0) await sleep(Math.max(settleMs, 320));
    trace.push(
      makeTrace(
        phase,
        "exit_jiggle_mode",
        "检测到 iOS 主屏幕编辑抖动模式，已按 Home 键退出",
        keyRes.ok,
      ),
    );
    let reObs = await driver.observe({
      ...(platform ? { platform } : {}),
      deviceType,
      serial,
    });
    if (!reObs.ok) return obs;

    // Fallback: on iOS 26 Continuity, pressing Home on Page 1 may leave Jiggle Mode active -> tap '完成/Done'!
    if (isIosHomeJiggleMode(reObs.blocks)) {
      const retryDone = findJiggleDoneButton(reObs.blocks);
      if (retryDone) {
        const tapDone = await driver.tap({
          x: roundCoord(retryDone.center[0]),
          y: roundCoord(retryDone.center[1]),
          deviceType,
          serial,
        });
        if (settleMs > 0) await sleep(Math.max(settleMs, 260));
        trace.push(
          makeTrace(
            phase,
            "exit_jiggle_mode_done",
            "Home 键后仍处抖动模式，补点右上角「完成」确保退出编辑态",
            tapDone.ok,
          ),
        );
        const finalObs = await driver.observe({
          ...(platform ? { platform } : {}),
          deviceType,
          serial,
        });
        if (finalObs.ok) reObs = finalObs;
      }
    }

    return reObs;
  };

  const closeIosSpotlight = async (
    deviceType: PhoneDeviceType,
    serial: string | undefined,
  ): Promise<void> => {
    await driver.key({ key: "home", deviceType, serial });
    if (settleMs > 0) await sleep(Math.min(settleMs, 150));
  };

  const openVerifiedIosSpotlight = async (
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    phase: PhoneCollectPhase,
    currentObs?: PhoneObserveResult,
  ): Promise<{
    opened: boolean;
    obs?: PhoneObserveResult;
    humanGate: PhoneHumanGate | null;
  }> => {
    // CRITICAL on iOS 26: Cmd+3 (spotlight) is a TOGGLE! Never press it again if Spotlight is already open.
    let preObs = currentObs ?? (await driver.observe({ deviceType, serial }));
    if (preObs.ok) {
      const preGate = detectHumanGateFromBlocks(preObs.blocks);
      if (preGate && preGate.reason === "device_locked") {
        return { opened: false, obs: preObs, humanGate: preGate };
      }
      if (isSpotlightOpen(preObs.blocks)) {
        trace.push(
          makeTrace(phase, "open_spotlight", "iOS Spotlight 已处于打开状态，跳过重复触发", true),
        );
        return { opened: true, obs: preObs, humanGate: null };
      }
      preObs = await exitJiggleModeIfNeeded(preObs, deviceType, serial, trace, phase);
      const preCls = classifyScreenState(preObs.blocks);
      if (preCls.state !== "spotlight_search" && preCls.state !== "home_screen") {
        await driver.key({ key: "home", deviceType, serial });
        trace.push(
          makeTrace(
            phase,
            "return_home_before_spotlight",
            `当前处于 ${preCls.state}，先按 Home 返回主屏幕再打开 Spotlight`,
            true,
          ),
        );
        if (settleMs > 0) await sleep(Math.max(settleMs, 380));
        const homeObs = await driver.observe({ deviceType, serial });
        if (homeObs.ok) {
          const homeGate = detectHumanGateFromBlocks(homeObs.blocks);
          if (homeGate && homeGate.reason === "device_locked") {
            return { opened: false, obs: homeObs, humanGate: homeGate };
          }
          preObs = await exitJiggleModeIfNeeded(homeObs, deviceType, serial, trace, phase);
          if (isSpotlightOpen(preObs.blocks)) {
            trace.push(
              makeTrace(phase, "open_spotlight", "返回主屏幕后 iOS Spotlight 已打开", true),
            );
            return { opened: true, obs: preObs, humanGate: null };
          }
        }
      }
    }

    // Attempt 1: Native Spotlight key shortcut (Cmd+3)
    const spKey = await driver.key({ key: "spotlight", deviceType, serial });
    if (settleMs > 0) await sleep(settleMs);
    if (spKey.ok) {
      const obs1 = await driver.observe({ deviceType, serial });
      if (obs1.ok) {
        const gate1 = detectHumanGateFromBlocks(obs1.blocks);
        if (gate1 && gate1.reason === "device_locked") {
          return { opened: false, obs: obs1, humanGate: gate1 };
        }
        if (isSpotlightOpen(obs1.blocks)) {
          trace.push(
            makeTrace(phase, "open_spotlight", "已通过快捷键打开并验证 iOS Spotlight", true),
          );
          return { opened: true, obs: obs1, humanGate: null };
        }
      }
    }

    // Attempt 2: Press Home once more (clears any folder/modal/Jiggle mode) and retry zero-focus Spotlight shortcut.
    // NEVER perform a downward Home Screen drag gesture here, as it can trigger iOS Jiggle/Edit mode!
    await driver.key({ key: "home", deviceType, serial });
    if (settleMs > 0) await sleep(Math.max(settleMs, 380));
    await driver.key({ key: "spotlight", deviceType, serial });
    if (settleMs > 0) await sleep(settleMs);
    const obs2 = await driver.observe({ deviceType, serial });
    if (!obs2.ok) {
      trace.push(
        makeTrace(phase, "open_spotlight", "未能打开 iOS Spotlight（重试快捷键观测失败）", false),
      );
      return { opened: false, humanGate: null };
    }
    const gate2 = detectHumanGateFromBlocks(obs2.blocks);
    if (gate2 && gate2.reason === "device_locked") {
      return { opened: false, obs: obs2, humanGate: gate2 };
    }
    const opened = isSpotlightOpen(obs2.blocks);
    trace.push(
      makeTrace(
        phase,
        "open_spotlight",
        opened
          ? "已重试返回主屏幕并通过快捷键打开验证 iOS Spotlight"
          : "未能验证 iOS Spotlight 已打开，将改用桌面视觉扫描",
        opened,
      ),
    );
    return { opened, obs: obs2, humanGate: null };
  };

  const probePlatformInSpotlight = async (
    platform: PhonePlatform,
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    phase: PhoneCollectPhase,
    onlyDeviceLockedGate: boolean,
    visionSettings?: PhoneVisionModelSettings,
  ): Promise<{
    ok: boolean;
    obs?: PhoneObserveResult;
    parsed: IosSpotlightDiscoveryParse;
    usedVlm?: boolean;
    humanGate: PhoneHumanGate | null;
  }> => {
    const entry = PHONE_APP_CATALOG[platform];
    await driver.key({ key: "clear", deviceType, serial });
    await driver.type({
      text: entry.asciiSpotlightQuery,
      submit: false,
      mode: "unicode",
      deviceType,
      serial,
    });
    if (settleMs > 0) await sleep(settleMs);

    let spObs = await driver.observe({ deviceType, serial });
    if (!spObs.ok) {
      return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: null };
    }

    const gate1 = detectHumanGateFromBlocks(spObs.blocks);
    if (gate1 && (!onlyDeviceLockedGate || gate1.reason === "device_locked")) {
      return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gate1 };
    }

    let parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
    let hadPinyinBar = false;

    // iOS 26 Pinyin Candidate Bar Check: commit raw ASCII buffer once with Enter without launching
    if (parsed.installState !== "installed" && hasPinyinCandidateBar(spObs.blocks)) {
      hadPinyinBar = true;
      await driver.key({ key: "enter", deviceType, serial });
      trace.push(
        makeTrace(
          phase,
          "commit_pinyin_buffer",
          `检测到拼音候选栏，提交检索词「${entry.asciiSpotlightQuery}」`,
          true,
        ),
      );
      if (settleMs > 0) await sleep(settleMs);
      const committedObs = await driver.observe({ deviceType, serial });
      if (committedObs.ok) {
        spObs = committedObs;
        const gate2 = detectHumanGateFromBlocks(spObs.blocks);
        if (gate2 && (!onlyDeviceLockedGate || gate2.reason === "device_locked")) {
          return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gate2 };
        }
        parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
      }
    }

    // Exact Chinese Spotlight retry when ASCII Pinyin commit (e.g. "liepin") only showed web suggestions without App Store "获取"
    const cjkQuery = entry.spotlightQueries.find((q) => /[\u4e00-\u9fa5]/u.test(q));
    if (
      parsed.installState !== "installed" &&
      !parsed.authoritative &&
      hadPinyinBar &&
      cjkQuery &&
      isSpotlightOpen(spObs.blocks)
    ) {
      await driver.key({ key: "clear", deviceType, serial });
      await driver.type({
        text: cjkQuery,
        submit: false,
        mode: "paste",
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          phase,
          "spotlight_cjk_retry",
          `拼音英文词未命中本地 App，改用中文名称「${cjkQuery}」精确检索`,
          true,
        ),
      );
      if (settleMs > 0) await sleep(Math.max(settleMs, 320));
      const cjkObs = await driver.observe({ deviceType, serial });
      if (cjkObs.ok) {
        spObs = cjkObs;
        const gateCjk = detectHumanGateFromBlocks(spObs.blocks);
        if (gateCjk && (!onlyDeviceLockedGate || gateCjk.reason === "device_locked")) {
          return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gateCjk };
        }
        parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
      }
    }

    // Multimodal Vision Model (VLM) Spotlight fallback ONLY when OCR returned sparse blocks (< 4)
    if (
      parsed.installState !== "installed" &&
      !parsed.authoritative &&
      deps.visionAdvisor &&
      spObs.imagePath &&
      spObs.blocks.length < 4 &&
      isSpotlightOpen(spObs.blocks)
    ) {
      const vlmRes = await deps.visionAdvisor.locateAppsOnScreen({
        imagePath: spObs.imagePath,
        blocks: spObs.blocks,
        targetPlatforms: [platform],
        context: "spotlight",
        settings: visionSettings,
      });
      const vlmHit = vlmRes.icons.find((i) => i.platform === platform);
      if (vlmHit) {
        trace.push(
          makeTrace(
            phase,
            "spotlight_vlm_match",
            `视觉模型（${vlmRes.modelName ?? "VLM"}）在 Spotlight 中识别到 ${entry.platformName}`,
            true,
          ),
        );
        return {
          ok: true,
          obs: spObs,
          parsed: {
            installState: "installed",
            authoritative: true,
            matchedLabel: vlmHit.matchedLabel,
            tapCenter: vlmHit.iconCenter,
          },
          usedVlm: true,
          humanGate: null,
        };
      }
    }

    return { ok: true, obs: spObs, parsed, humanGate: null };
  };

  const verifyForegroundAfterLaunch = async (
    platform: PhonePlatform,
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    existingApps: readonly PhoneDiscoveredApp[] | undefined,
    initialObs?: PhoneObserveResult,
  ): Promise<PhoneAppLaunchResult> => {
    const catalog = PHONE_APP_CATALOG[platform];
    let lastState: PhoneScreenState = "unknown";

    for (let poll = 0; poll < 4; poll += 1) {
      let vObs: PhoneObserveResult;
      if (poll === 0 && initialObs?.ok) {
        vObs = initialObs;
      } else {
        if (launchSettleMs > 0) await sleep(launchSettleMs);
        vObs = await driver.observe({ platform, deviceType, serial });
      }
      if (!vObs.ok) {
        lastState = "unknown";
        continue;
      }
      const vCls = classifyScreenState(vObs.blocks, platform, vObs.cards.length);
      lastState = vCls.state;

      if (vCls.humanGate) {
        trace.push(
          makeTrace(
            "paused_for_human",
            "launch_human_gate",
            `启动 ${catalog.platformName} 后遇到人工拦截（${vCls.humanGate.matchedText}）`,
            false,
          ),
        );
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: true,
          screenState: vCls.state,
          humanGate: vCls.humanGate,
          trace,
          error: vCls.humanGate.reason,
        };
      }

      if (vCls.state === "benign_popup" && vCls.dismissTarget) {
        const dismissTap = await driver.tap({
          x: vCls.dismissTarget.center[0],
          y: vCls.dismissTarget.center[1],
          deviceType,
          serial,
        });
        trace.push(
          makeTrace(
            "dismissing_popup",
            "dismiss_benign_popup",
            `自动关闭弹窗「${vCls.dismissTarget.text}」`,
            dismissTap.ok,
          ),
        );
        continue;
      }

      if (vCls.detectedPlatform === platform) {
        const updatedCache: PhoneDiscoveredApp[] = [
          ...(existingApps ?? [])
            .filter((a) => a.platform !== platform)
            .map((a) => ({ ...a, active: false })),
          {
            platform,
            platformName: catalog.platformName,
            installState: "installed",
            active: true,
            discoveryMethod: deviceType === "android-scrcpy" ? "adb-pm" : "foreground-ocr",
            checkedAt: now().toISOString(),
          },
        ];
        driver.updateDiscoveryCache?.(updatedCache, platform, now().toISOString());
        trace.push(
          makeTrace(
            "launching_app",
            "launch_verified",
            `已验证 ${catalog.platformName} 在前台打开（${vCls.state}）`,
            true,
          ),
        );
        return {
          ok: true,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: true,
          screenState: vCls.state,
          humanGate: null,
          trace,
        };
      }
    }

    trace.push(
      makeTrace(
        "launching_app",
        "launch_verification_failed",
        `未能验证 ${catalog.platformName} 已在前台打开（当前画面仍为：${lastState}）`,
        false,
      ),
    );
    return {
      ok: false,
      platform,
      platformName: catalog.platformName,
      launched: false,
      screenState: lastState,
      humanGate: null,
      trace,
      error: "launch_verification_failed",
      message: `未能验证 ${catalog.platformName} 已在前台打开（当前画面仍为：${lastState}），已中止后续操作。`,
    };
  };

  const discoverApps: PhoneNavigator["discoverApps"] = async (options = {}) => {
    const startedMs = now().getTime();
    const strategy = options.strategy ?? "auto";
    const targetPlatforms =
      options.platforms && options.platforms.length > 0
        ? [...new Set(options.platforms)]
        : [...PHONE_PLATFORMS];
    const trace: PhoneActionTraceEntry[] = [];

    const status = await driver.getStatus();
    const deviceType = options.deviceType ?? status.activeDeviceType;
    const serial = options.serial;

    if (!deviceType) {
      return {
        ok: false,
        error: "no_active_phone_device",
        strategy,
        elapsedMs: Math.max(1, now().getTime() - startedMs),
        apps: [],
        activePlatform: null,
        screenState: "unknown",
        humanGate: null,
        trace,
      };
    }

    const checkedAt = now().toISOString();

    // ── Android: instant pm list packages + dumpsys foreground ──
    if (deviceType === "android-scrcpy") {
      const [pkgSet, fgPkg] = await Promise.all([
        driver.listAndroidPackages ? driver.listAndroidPackages(serial) : Promise.resolve(new Set<string>()),
        driver.getAndroidForegroundPackage
          ? driver.getAndroidForegroundPackage(serial)
          : Promise.resolve(null),
      ]);
      const activePlatform = findPlatformByAndroidPackage(fgPkg);
      const apps: PhoneDiscoveredApp[] = targetPlatforms.map((platform) => {
        const entry = PHONE_APP_CATALOG[platform];
        const matchedPkg = entry.androidPackages.find((pkg) => pkgSet.has(pkg));
        return {
          platform,
          platformName: entry.platformName,
          installState: matchedPkg ? "installed" : "not_installed",
          active: Boolean(matchedPkg && fgPkg && matchedPkg === fgPkg),
          discoveryMethod: "adb-pm",
          ...(matchedPkg ? { packageName: matchedPkg } : {}),
          checkedAt,
        };
      });
      const installedCount = apps.filter((a) => a.installState === "installed").length;
      trace.push(
        makeTrace(
          "discovering",
          "adb_pm_discover",
          `Android 包管理器检测完成：已安装 ${installedCount}/${apps.length} 个招聘 App`,
          true,
        ),
      );
      driver.updateDiscoveryCache?.(apps, activePlatform, checkedAt);
      return {
        ok: true,
        deviceType,
        strategy,
        elapsedMs: Math.max(1, now().getTime() - startedMs),
        apps,
        activePlatform,
        screenState: activePlatform ? "target_app_job_list" : "other_app",
        humanGate: null,
        trace,
      };
    }

    // ── iOS: current-screen OCR + optional Spotlight / Home Screen scan ──
    let initialObs = await driver.observe({ deviceType, serial });
    if (!initialObs.ok) {
      return {
        ok: false,
        error: initialObs.error ?? "observe_failed",
        deviceType,
        strategy,
        elapsedMs: Math.max(1, now().getTime() - startedMs),
        apps: [],
        activePlatform: null,
        screenState: "unknown",
        humanGate: null,
        trace,
      };
    }

    initialObs = await tryReconnectContinuityIfEnded(
      initialObs,
      undefined,
      deviceType,
      serial,
      trace,
    );
    initialObs = await exitJiggleModeIfNeeded(
      initialObs,
      deviceType,
      serial,
      trace,
      "discovering",
    );

    const initialCls = classifyScreenState(initialObs.blocks);
    const cachedMap = new Map<PhonePlatform, PhoneDiscoveredApp>(
      (status.discoveredApps ?? []).map((item) => [item.platform, item]),
    );

    const appMap = new Map<PhonePlatform, PhoneDiscoveredApp>();
    for (const platform of targetPlatforms) {
      const entry = PHONE_APP_CATALOG[platform];
      const homeIcon = initialCls.visibleAppIcons.find((icon) => icon.platform === platform);
      if (initialCls.detectedPlatform === platform) {
        appMap.set(platform, {
          platform,
          platformName: entry.platformName,
          installState: "installed",
          active: true,
          discoveryMethod: "foreground-ocr",
          checkedAt,
        });
      } else if (homeIcon) {
        appMap.set(platform, {
          platform,
          platformName: entry.platformName,
          installState: "installed",
          active: false,
          discoveryMethod: "homescreen-ocr",
          matchedLabel: homeIcon.matchedLabel,
          iconCenter: homeIcon.iconCenter,
          homePage: 1,
          checkedAt,
        });
      } else if (strategy === "fast" && cachedMap.has(platform)) {
        const prev = cachedMap.get(platform)!;
        appMap.set(platform, { ...prev, active: false });
      } else {
        appMap.set(platform, {
          platform,
          platformName: entry.platformName,
          installState: "unknown",
          active: false,
          discoveryMethod: "none",
          checkedAt,
        });
      }
    }

    if (initialCls.humanGate) {
      const apps = targetPlatforms.map((p) => appMap.get(p)!);
      trace.push(
        makeTrace(
          "paused_for_human",
          "human_gate",
          `检测到人工验证或锁屏（${initialCls.humanGate.matchedText}），暂停发现`,
          false,
        ),
      );
      return {
        ok: false,
        error: initialCls.humanGate.reason,
        deviceType,
        strategy,
        elapsedMs: Math.max(1, now().getTime() - startedMs),
        apps,
        activePlatform: initialCls.detectedPlatform,
        screenState: initialCls.state,
        humanGate: initialCls.humanGate,
        trace,
      };
    }

    trace.push(
      makeTrace(
        "discovering",
        "observe_initial_screen",
        `首屏状态 ${initialCls.state}${initialCls.detectedPlatform ? `（前台：${PHONE_PLATFORM_NAMES[initialCls.detectedPlatform]}）` : ""}`,
        true,
      ),
    );

    let finalHumanGate: PhoneHumanGate | null = null;
    let finalScreenState: PhoneScreenState = initialCls.state;
    let spotlightOpened = false;
    let spotlightResolvedCount = 0;

    // Stage 1: Verified iOS Spotlight probe (deterministic ANSI ASCII typing + Pinyin commit check)
    if (strategy === "auto" || strategy === "spotlight") {
      const unresolved = targetPlatforms.filter(
        (p) => appMap.get(p)?.installState === "unknown",
      );
      if (unresolved.length > 0) {
        const spOpenRes = await openVerifiedIosSpotlight(
          deviceType,
          serial,
          trace,
          "discovering",
          initialObs,
        );
        if (spOpenRes.humanGate) {
          finalHumanGate = spOpenRes.humanGate;
          finalScreenState =
            spOpenRes.humanGate.reason === "device_locked" ? "device_locked" : "human_gate";
        } else if (spOpenRes.opened) {
          spotlightOpened = true;
          const nonAuthoritativeMisses = new Set<PhonePlatform>();
          for (const platform of unresolved) {
            const entry = PHONE_APP_CATALOG[platform];
            const probe = await probePlatformInSpotlight(
              platform,
              deviceType,
              serial,
              trace,
              "discovering",
              true,
              options.visionModel,
            );
            if (probe.humanGate) {
              finalHumanGate = probe.humanGate;
              finalScreenState = "device_locked";
              break;
            }
            if (!probe.ok) continue;

            const { parsed, usedVlm } = probe;
            if (parsed.installState === "installed" || parsed.authoritative) {
              spotlightResolvedCount += 1;
            } else if (parsed.installState === "not_installed") {
              nonAuthoritativeMisses.add(platform);
            }
            appMap.set(platform, {
              platform,
              platformName: entry.platformName,
              // Non-authoritative Spotlight miss stays 'unknown' until Home Screen + VLM sweep confirms!
              installState:
                parsed.installState === "not_installed" && !parsed.authoritative
                  ? "unknown"
                  : parsed.installState,
              active: false,
              discoveryMethod:
                parsed.installState === "installed"
                  ? usedVlm
                    ? "spotlight-vlm"
                    : "ios-spotlight"
                  : parsed.authoritative
                    ? "ios-spotlight"
                    : "none",
              ...(parsed.matchedLabel ? { matchedLabel: parsed.matchedLabel } : {}),
              ...(parsed.tapCenter ? { iconCenter: parsed.tapCenter } : {}),
              checkedAt: now().toISOString(),
            });
            trace.push(
              makeTrace(
                "discovering",
                "spotlight_probe",
                `${entry.platformName}：${
                  parsed.installState === "installed"
                    ? "已安装"
                    : parsed.authoritative
                      ? "未安装（App Store 确认）"
                      : "Spotlight 未直接命中，待桌面视觉核验"
                }`,
                true,
              ),
            );
          }
          void nonAuthoritativeMisses;
          // Close Spotlight cleanly via Home key
          if (!finalHumanGate) {
            await closeIosSpotlight(deviceType, serial);
          }
        }
      }
    }

    // Stage 2: Visual Home-Screen Page Sweep (+ Multimodal VLM Co-Pilot)
    // Runs on explicit "homescreen", OR in "auto" whenever any platform remains "unknown" (including non-authoritative Spotlight misses!)
    const hasRemainingUnknown = targetPlatforms.some(
      (p) => appMap.get(p)?.installState === "unknown",
    );
    const needsHomeSweep =
      !finalHumanGate &&
      (strategy === "homescreen" || (strategy === "auto" && hasRemainingUnknown));
    void spotlightOpened;
    void spotlightResolvedCount;

    if (needsHomeSweep) {
      // Press Home twice (320ms apart) so iOS reliably returns to Home Screen Page 1 before sweeping
      await driver.key({ key: "home", deviceType, serial });
      if (settleMs > 0) await sleep(Math.max(settleMs, 320));
      await driver.key({ key: "home", deviceType, serial });
      if (settleMs > 0) await sleep(Math.max(settleMs, 320));

      let prevSha = "";
      let prevSig: Set<string> = new Set();
      let vlmCallsUsed = 0;
      const sweepStartMs = now().getTime();
      for (let page = 0; page < MAX_HOME_SWEEP_PAGES; page += 1) {
        if (page > 0 && now().getTime() - sweepStartMs > MAX_SWEEP_BUDGET_MS) {
          trace.push(
            makeTrace(
              "discovering",
              "sweep_budget_reached",
              `桌面扫描已达时间预算上限（第 ${page} 页），提前结束以防请求超时`,
              true,
            ),
          );
          break;
        }
        let pageObs = await driver.observe({ deviceType, serial });
        if (!pageObs.ok) break;
        const gate = detectHumanGateFromBlocks(pageObs.blocks);
        if (gate && gate.reason === "device_locked") {
          finalHumanGate = gate;
          finalScreenState = "device_locked";
          break;
        }
        pageObs = await exitJiggleModeIfNeeded(
          pageObs,
          deviceType,
          serial,
          trace,
          "discovering",
          undefined,
          page > 0,
        );
        // HARD SAFETY INVARIANT: NEVER swipe or tap Home Screen if iOS is still in Jiggle/Edit Mode!
        if (isIosHomeJiggleMode(pageObs.blocks)) {
          trace.push(
            makeTrace(
              "discovering",
              "jiggle_freeze_guard",
              "桌面仍处编辑抖动状态，已立即锁定翻页操作以保护现有图标布局",
              false,
            ),
          );
          break;
        }
        if (page > 0 && isSameHomePagePerceptually(prevSha, prevSig, pageObs)) {
          break;
        }
        const pageCls = classifyScreenState(pageObs.blocks);
        finalScreenState = pageCls.state;
        const pageSpotted: PhonePlatform[] = [];
        for (const icon of pageCls.visibleAppIcons) {
          if (!appMap.has(icon.platform)) continue;
          const existing = appMap.get(icon.platform)!;
          if (existing.installState !== "installed") {
            appMap.set(icon.platform, {
              platform: icon.platform,
              platformName: PHONE_PLATFORM_NAMES[icon.platform],
              installState: "installed",
              active: false,
              discoveryMethod: "homescreen-ocr",
              matchedLabel: icon.matchedLabel,
              iconCenter: icon.iconCenter,
              homePage: page + 1,
              checkedAt: now().toISOString(),
            });
          }
          pageSpotted.push(icon.platform);
        }

        // Multimodal Vision Model (VLM) assist (bounded to MAX_SWEEP_VLM_CALLS so multi-page sweeps never time out!)
        const stillMissingOnPage = targetPlatforms.filter(
          (p) => appMap.get(p)?.installState === "unknown",
        );
        if (
          stillMissingOnPage.length > 0 &&
          vlmCallsUsed < MAX_SWEEP_VLM_CALLS &&
          deps.visionAdvisor &&
          pageObs.imagePath &&
          pageCls.state === "home_screen"
        ) {
          vlmCallsUsed += 1;
          const vlmRes = await deps.visionAdvisor.locateAppsOnScreen({
            imagePath: pageObs.imagePath,
            blocks: pageObs.blocks,
            targetPlatforms: stillMissingOnPage,
            context: "home_screen",
            settings: options.visionModel,
          });
          if (vlmRes.jiggleMode) {
            trace.push(
              makeTrace(
                "discovering",
                "vlm_jiggle_guard",
                `视觉模型（${vlmRes.modelName ?? "VLM"}）检测到桌面抖动编辑态，已中止翻页保护布局`,
                false,
              ),
            );
            break;
          }
          for (const vlmIcon of vlmRes.icons) {
            if (!appMap.has(vlmIcon.platform)) continue;
            const existing = appMap.get(vlmIcon.platform)!;
            if (existing.installState !== "installed") {
              appMap.set(vlmIcon.platform, {
                platform: vlmIcon.platform,
                platformName: PHONE_PLATFORM_NAMES[vlmIcon.platform],
                installState: "installed",
                active: false,
                discoveryMethod: "homescreen-vlm",
                matchedLabel: vlmIcon.matchedLabel,
                iconCenter: vlmIcon.iconCenter,
                homePage: page + 1,
                checkedAt: now().toISOString(),
              });
              pageSpotted.push(vlmIcon.platform);
              trace.push(
                makeTrace(
                  "discovering",
                  "homescreen_vlm_match",
                  `视觉模型（${vlmRes.modelName ?? "VLM"}）在桌面第 ${page + 1} 页识别到 ${PHONE_PLATFORM_NAMES[vlmIcon.platform]}`,
                  true,
                ),
              );
            }
          }
        }

        const spottedNames = [...new Set(pageSpotted)]
          .map((p) => PHONE_PLATFORM_NAMES[p])
          .join("、");
        trace.push(
          makeTrace(
            "discovering",
            "homescreen_scan",
            spottedNames
              ? `桌面第 ${page + 1} 页发现：${spottedNames}`
              : `桌面第 ${page + 1} 页扫描完成，未发现招聘 App 图标`,
            true,
          ),
        );
        const reachedLibrary = pageObs.blocks.some((b) => HOME_LIBRARY_RE.test(cleanText(b.text)));
        const allFound = targetPlatforms.every((p) => appMap.get(p)?.installState === "installed");
        if (reachedLibrary || allFound) {
          break;
        }
        prevSha = pageObs.sha256;
        prevSig = extractHomePageSignature(pageObs.blocks);
        if (page < MAX_HOME_SWEEP_PAGES - 1) {
          // Swipe strictly inside the icon-free gap (y = 0.812) between Row 6 labels and Page Dots
          await driver.swipe({
            from: [0.84, 0.812],
            to: [0.16, 0.812],
            durationMs: 160,
            deviceType,
            serial,
          });
          if (settleMs > 0) await sleep(settleMs);
        }
      }
    }

    const apps = targetPlatforms.map((p) => appMap.get(p)!);
    driver.updateDiscoveryCache?.(apps, initialCls.detectedPlatform, now().toISOString());

    return {
      ok: !finalHumanGate,
      ...(finalHumanGate ? { error: finalHumanGate.reason } : {}),
      deviceType,
      strategy,
      elapsedMs: Math.max(1, now().getTime() - startedMs),
      apps,
      activePlatform: initialCls.detectedPlatform,
      screenState: finalScreenState,
      humanGate: finalHumanGate,
      trace,
    };
  };

  const launchApp: PhoneNavigator["launchApp"] = async (options) => {
    const { platform, serial } = options;
    const catalog = PHONE_APP_CATALOG[platform];
    const trace: PhoneActionTraceEntry[] = [];

    const status = await driver.getStatus();
    const deviceType = options.deviceType ?? status.activeDeviceType;
    if (!deviceType) {
      return {
        ok: false,
        platform,
        platformName: catalog.platformName,
        launched: false,
        screenState: "unknown",
        humanGate: null,
        trace,
        error: "no_active_phone_device",
        message: "未检测到可用的手机镜像设备。",
      };
    }

    // ── Android Launch ──
    if (deviceType === "android-scrcpy") {
      const pkgSet = driver.listAndroidPackages
        ? await driver.listAndroidPackages(serial)
        : new Set<string>();
      const matchedPkg = catalog.androidPackages.find((p) => pkgSet.has(p));

      if (pkgSet.size > 0 && !matchedPkg) {
        trace.push(
          makeTrace(
            "launching_app",
            "android_not_installed",
            `Android 设备未安装 ${catalog.platformName}`,
            false,
          ),
        );
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          installed: false,
          launched: false,
          screenState: "other_app",
          humanGate: null,
          trace,
          error: "app_not_installed",
          message: `手机未安装 ${catalog.platformName}，请先安装后再采集。`,
        };
      }

      const fgPkg = driver.getAndroidForegroundPackage
        ? await driver.getAndroidForegroundPackage(serial)
        : null;
      const pkgToLaunch = matchedPkg ?? catalog.androidPackages[0]!;

      if (fgPkg && fgPkg === pkgToLaunch) {
        trace.push(
          makeTrace("launching_app", "already_foreground", `${catalog.platformName} 已在前台`, true),
        );
        const { cls } = await dismissBenignPopups(platform, deviceType, serial, trace);
        return {
          ok: true,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: true,
          alreadyForeground: true,
          screenState: cls.state,
          humanGate: cls.humanGate,
          trace,
        };
      }

      const launchRes = driver.launchAndroidPackage
        ? await driver.launchAndroidPackage(pkgToLaunch, serial)
        : { ok: false, error: "android_launch_unsupported" };
      if (!launchRes.ok) {
        trace.push(
          makeTrace(
            "launching_app",
            "android_launch_failed",
            `启动 ${pkgToLaunch} 失败：${launchRes.error ?? "unknown"}`,
            false,
          ),
        );
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          installed: Boolean(matchedPkg),
          launched: false,
          screenState: "other_app",
          humanGate: null,
          trace,
          error: launchRes.error ?? "android_launch_failed",
        };
      }

      trace.push(
        makeTrace("launching_app", "android_monkey_launch", `已通过 adb 启动 ${catalog.platformName} (${pkgToLaunch})`, true),
      );
      return verifyForegroundAfterLaunch(platform, deviceType, serial, trace, status.discoveredApps);
    }

    // ── iOS Launch (Verified Multi-Path: Foreground -> Home Icon -> Verified Spotlight -> Home Sweep) ──
    let obs = await driver.observe({ platform, deviceType, serial });
    if (!obs.ok) {
      return {
        ok: false,
        platform,
        platformName: catalog.platformName,
        launched: false,
        screenState: "unknown",
        humanGate: null,
        trace,
        error: obs.error ?? "observe_failed",
      };
    }

    obs = await tryReconnectContinuityIfEnded(obs, platform, deviceType, serial, trace);
    obs = await exitJiggleModeIfNeeded(obs, deviceType, serial, trace, "launching_app", platform);

    const cls = classifyScreenState(obs.blocks, platform, obs.cards.length);
    if (cls.humanGate) {
      trace.push(
        makeTrace(
          "paused_for_human",
          "human_gate",
          `检测到人工验证或锁屏（${cls.humanGate.matchedText}），无法自动启动`,
          false,
        ),
      );
      return {
        ok: false,
        platform,
        platformName: catalog.platformName,
        launched: false,
        screenState: cls.state,
        humanGate: cls.humanGate,
        trace,
        error: cls.humanGate.reason,
      };
    }

    // 1. Already foreground in target app
    if (cls.detectedPlatform === platform) {
      trace.push(
        makeTrace("launching_app", "already_foreground", `${catalog.platformName} 已在前台运行`, true),
      );
      const { cls: afterCls } = await dismissBenignPopups(platform, deviceType, serial, trace, obs);
      if (afterCls.humanGate) {
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: true,
          alreadyForeground: true,
          screenState: afterCls.state,
          humanGate: afterCls.humanGate,
          trace,
          error: afterCls.humanGate.reason,
        };
      }
      return {
        ok: true,
        platform,
        platformName: catalog.platformName,
        installed: true,
        launched: true,
        alreadyForeground: true,
        screenState: afterCls.state,
        humanGate: null,
        trace,
      };
    }

    // 2. Visible icon on current Home Screen -> tap icon directly & verify foreground
    const visibleIcon =
      cls.state === "home_screen"
        ? cls.visibleAppIcons.find((i) => i.platform === platform)
        : undefined;
    if (visibleIcon) {
      const tapRes = await driver.tap({
        x: visibleIcon.iconCenter[0],
        y: visibleIcon.iconCenter[1],
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          "launching_app",
          "tap_homescreen_icon",
          `点击桌面图标「${visibleIcon.matchedLabel}」启动 ${catalog.platformName}`,
          tapRes.ok,
        ),
      );
      if (!tapRes.ok) {
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: false,
          screenState: cls.state,
          humanGate: null,
          trace,
          error: tapRes.error ?? "tap_icon_failed",
        };
      }
      return verifyForegroundAfterLaunch(platform, deviceType, serial, trace, status.discoveredApps);
    }

    // 3. Verified Spotlight Launch (NEVER blindly press Enter when installState is unknown!)
    let lastState: PhoneScreenState = cls.state;
    const spOpenRes = await openVerifiedIosSpotlight(
      deviceType,
      serial,
      trace,
      "launching_app",
      obs,
    );
    if (spOpenRes.humanGate) {
      return {
        ok: false,
        platform,
        platformName: catalog.platformName,
        launched: false,
        screenState: spOpenRes.humanGate.reason === "device_locked" ? "device_locked" : "human_gate",
        humanGate: spOpenRes.humanGate,
        trace,
        error: spOpenRes.humanGate.reason,
      };
    }

    if (spOpenRes.opened) {
      const probe = await probePlatformInSpotlight(
        platform,
        deviceType,
        serial,
        trace,
        "launching_app",
        false,
        options.visionModel,
      );
      if (probe.humanGate) {
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          launched: false,
          screenState: probe.humanGate.reason === "device_locked" ? "device_locked" : "human_gate",
          humanGate: probe.humanGate,
          trace,
          error: probe.humanGate.reason,
        };
      }

      if (probe.ok) {
        const spParsed = probe.parsed;
        // ONLY abort before Home Screen Sweep when App Store / No Results AUTHORITATIVELY confirms not installed!
        if (spParsed.installState === "not_installed" && spParsed.authoritative) {
          await closeIosSpotlight(deviceType, serial);
          const existingCache = (status.discoveredApps ?? []).filter((a) => a.platform !== platform);
          driver.updateDiscoveryCache?.(
            [
              ...existingCache,
              {
                platform,
                platformName: catalog.platformName,
                installState: "not_installed",
                active: false,
                discoveryMethod: "ios-spotlight",
                checkedAt: now().toISOString(),
              },
            ],
            null,
            now().toISOString(),
          );
          trace.push(
            makeTrace(
              "launching_app",
              "spotlight_not_installed",
              `手机未安装 ${catalog.platformName}`,
              false,
            ),
          );
          return {
            ok: false,
            platform,
            platformName: catalog.platformName,
            installed: false,
            launched: false,
            screenState: "home_screen",
            humanGate: null,
            trace,
            error: "app_not_installed",
            message: `手机未安装 ${catalog.platformName}，请先在 App Store 安装后再采集。`,
          };
        }

        if (spParsed.installState === "installed") {
          // If Pinyin Candidate Bar (e.g. '1 博士生') is still active when Top Hit matched, first Enter commits Pinyin, second Enter launches!
          const pinyinStillOpen = Boolean(probe.obs && hasPinyinCandidateBar(probe.obs.blocks));
          if (pinyinStillOpen) {
            await driver.key({ key: "enter", deviceType, serial });
            if (settleMs > 0) await sleep(Math.min(settleMs, 180));
          }
          // Zero-focus Spotlight launch: try background Enter first via postToPid (no mouse tap / no focus switch)
          const enterRes = await driver.key({
            key: "enter",
            deviceType,
            serial,
          });
          trace.push(
            makeTrace(
              "launching_app",
              "spotlight_enter_launch",
              `通过 Enter 后台启动 Spotlight 匹配项 ${catalog.platformName}`,
              enterRes.ok,
            ),
          );

          let checkObs: PhoneObserveResult | undefined;
          if (enterRes.ok) {
            if (launchSettleMs > 0) await sleep(Math.min(launchSettleMs, 550));
            checkObs = await driver.observe({ platform, deviceType, serial });
            if (checkObs.ok && !isSpotlightOpen(checkObs.blocks)) {
              return verifyForegroundAfterLaunch(
                platform,
                deviceType,
                serial,
                trace,
                status.discoveredApps,
                checkObs,
              );
            }
          }

          // Fallback to coordinate tap ONLY if Spotlight stayed open (or Enter failed) and tapCenter exists
          if ((!enterRes.ok || (checkObs?.ok && isSpotlightOpen(checkObs.blocks))) && spParsed.tapCenter) {
            const tapRes = await driver.tap({
              x: spParsed.tapCenter[0],
              y: spParsed.tapCenter[1],
              deviceType,
              serial,
            });
            trace.push(
              makeTrace(
                "launching_app",
                "spotlight_launch",
                `点击 Spotlight 匹配项启动 ${catalog.platformName}`,
                tapRes.ok,
              ),
            );
            if (!tapRes.ok) {
              return {
                ok: false,
                platform,
                platformName: catalog.platformName,
                installed: true,
                launched: false,
                screenState: "spotlight_search",
                humanGate: null,
                trace,
                error: tapRes.error ?? "spotlight_tap_failed",
              };
            }
            return verifyForegroundAfterLaunch(
              platform,
              deviceType,
              serial,
              trace,
              status.discoveredApps,
            );
          }

          if (enterRes.ok) {
            return verifyForegroundAfterLaunch(
              platform,
              deviceType,
              serial,
              trace,
              status.discoveredApps,
              checkObs?.ok ? checkObs : undefined,
            );
          }
        }
      }

      // Spotlight did not yield a verified installed Top Hit -> close Spotlight cleanly via Home before sweep
      await closeIosSpotlight(deviceType, serial);
    }

    // 4. Visual Home Screen Page Sweep Fallback (up to 16 pages, starting cleanly from Page 1)
    await driver.key({ key: "home", deviceType, serial });
    if (settleMs > 0) await sleep(Math.max(settleMs, 320));
    await driver.key({ key: "home", deviceType, serial });
    if (settleMs > 0) await sleep(Math.max(settleMs, 320));
    let prevSweepSha = "";
    let prevSweepSig: Set<string> = new Set();
    let launchVlmCallsUsed = 0;
    const launchSweepStartMs = now().getTime();
    for (let page = 0; page < MAX_HOME_SWEEP_PAGES; page += 1) {
      if (page > 0 && now().getTime() - launchSweepStartMs > MAX_SWEEP_BUDGET_MS) {
        trace.push(
          makeTrace(
            "launching_app",
            "sweep_budget_reached",
            `桌面查找已达时间预算上限（第 ${page} 页），提前结束以防请求超时`,
            false,
          ),
        );
        break;
      }
      let pageObs = await driver.observe({ deviceType, serial });
      if (!pageObs.ok) break;
      const pageGate = detectHumanGateFromBlocks(pageObs.blocks);
      if (pageGate) {
        return {
          ok: false,
          platform,
          platformName: catalog.platformName,
          launched: false,
          screenState: pageGate.reason === "device_locked" ? "device_locked" : "human_gate",
          humanGate: pageGate,
          trace,
          error: pageGate.reason,
        };
      }
      pageObs = await exitJiggleModeIfNeeded(
        pageObs,
        deviceType,
        serial,
        trace,
        "launching_app",
        platform,
        page > 0,
      );
      // HARD SAFETY INVARIANT: NEVER tap or swipe on a jiggling Home Screen!
      if (isIosHomeJiggleMode(pageObs.blocks)) {
        trace.push(
          makeTrace(
            "launching_app",
            "jiggle_freeze_guard",
            "桌面仍处编辑抖动状态，已立即终止桌面点击与翻页以保护现有布局",
            false,
          ),
        );
        break;
      }
      if (page > 0 && isSameHomePagePerceptually(prevSweepSha, prevSweepSig, pageObs)) {
        break;
      }
      const pageCls = classifyScreenState(pageObs.blocks, platform);
      lastState = pageCls.state;
      if (pageCls.detectedPlatform === platform) {
        return {
          ok: true,
          platform,
          platformName: catalog.platformName,
          installed: true,
          launched: true,
          screenState: pageCls.state,
          humanGate: null,
          trace,
        };
      }
      let foundIcon: { matchedLabel: string; iconCenter: [number, number]; viaVlm?: boolean } | undefined =
        pageCls.visibleAppIcons.find((i) => i.platform === platform);

      // Multimodal Vision Model (VLM) Home Screen + Folder icon locator (bounded to MAX_SWEEP_VLM_CALLS)
      if (
        !foundIcon &&
        launchVlmCallsUsed < MAX_SWEEP_VLM_CALLS &&
        deps.visionAdvisor &&
        pageObs.imagePath &&
        pageCls.state === "home_screen"
      ) {
        launchVlmCallsUsed += 1;
        const vlmRes = await deps.visionAdvisor.locateAppsOnScreen({
          imagePath: pageObs.imagePath,
          blocks: pageObs.blocks,
          targetPlatforms: [platform],
          context: "home_screen",
          settings: options.visionModel,
        });
        if (vlmRes.jiggleMode) {
          trace.push(
            makeTrace(
              "launching_app",
              "vlm_jiggle_guard",
              `视觉模型（${vlmRes.modelName ?? "VLM"}）检测到桌面抖动编辑态，已中止翻页保护布局`,
              false,
            ),
          );
          break;
        }
        const vlmHit = vlmRes.icons.find((i) => i.platform === platform);
        if (vlmHit) {
          foundIcon = {
            matchedLabel: vlmHit.matchedLabel,
            iconCenter: vlmHit.iconCenter,
            viaVlm: true,
          };
        } else if (vlmRes.openFolderCenter) {
          // Open folder containing recruitment mini-icon, re-observe, and tap target icon inside folder!
          const folderTap = await driver.tap({
            x: vlmRes.openFolderCenter[0],
            y: vlmRes.openFolderCenter[1],
            deviceType,
            serial,
          });
          trace.push(
            makeTrace(
              "launching_app",
              "open_home_folder",
              `视觉模型在第 ${page + 1} 页发现疑似招聘文件夹，点开查找 ${catalog.platformName}`,
              folderTap.ok,
            ),
          );
          if (folderTap.ok) {
            if (settleMs > 0) await sleep(Math.max(settleMs, 320));
            const folderObs = await driver.observe({ deviceType, serial });
            if (folderObs.ok && !isIosHomeJiggleMode(folderObs.blocks)) {
              const folderIcons = detectVisibleHomeAppIcons(folderObs.blocks);
              const folderHit = folderIcons.find((i) => i.platform === platform);
              if (folderHit) {
                foundIcon = folderHit;
              } else if (folderObs.imagePath) {
                const innerVlm = await deps.visionAdvisor.locateAppsOnScreen({
                  imagePath: folderObs.imagePath,
                  blocks: folderObs.blocks,
                  targetPlatforms: [platform],
                  context: "home_screen",
                  settings: options.visionModel,
                });
                const innerHit = innerVlm.icons.find((i) => i.platform === platform);
                if (innerHit) {
                  foundIcon = {
                    matchedLabel: innerHit.matchedLabel,
                    iconCenter: innerHit.iconCenter,
                    viaVlm: true,
                  };
                }
              }
              if (!foundIcon) {
                // Close folder cleanly via single Home press so page sweep can continue
                await driver.key({ key: "home", deviceType, serial });
                if (settleMs > 0) await sleep(Math.min(settleMs, 240));
              }
            }
          }
        }
      }

      if (foundIcon) {
        const tapRes = await driver.tap({
          x: foundIcon.iconCenter[0],
          y: foundIcon.iconCenter[1],
          deviceType,
          serial,
        });
        trace.push(
          makeTrace(
            "launching_app",
            foundIcon.viaVlm ? "tap_homescreen_vlm_icon" : "tap_homescreen_icon",
            `在桌面第 ${page + 1} 页${foundIcon.viaVlm ? "经视觉模型" : ""}找到并点击「${foundIcon.matchedLabel}」启动 ${catalog.platformName}`,
            tapRes.ok,
          ),
        );
        if (!tapRes.ok) {
          return {
            ok: false,
            platform,
            platformName: catalog.platformName,
            installed: true,
            launched: false,
            screenState: pageCls.state,
            humanGate: null,
            trace,
            error: tapRes.error ?? "tap_icon_failed",
          };
        }
        return verifyForegroundAfterLaunch(
          platform,
          deviceType,
          serial,
          trace,
          status.discoveredApps,
        );
      }

      const reachedLibrary = pageObs.blocks.some((b) => HOME_LIBRARY_RE.test(cleanText(b.text)));
      if (reachedLibrary) {
        break;
      }
      prevSweepSha = pageObs.sha256;
      prevSweepSig = extractHomePageSignature(pageObs.blocks);
      if (page < MAX_HOME_SWEEP_PAGES - 1) {
        // Swipe strictly inside the icon-free gap (y = 0.812) between Row 6 labels and Page Dots
        await driver.swipe({
          from: [0.84, 0.812],
          to: [0.16, 0.812],
          durationMs: 160,
          deviceType,
          serial,
        });
        if (settleMs > 0) await sleep(settleMs);
      }
    }

    // 5. Not found anywhere on device -> truthful failure, NEVER lie ok: true!
    trace.push(
      makeTrace(
        "launching_app",
        "app_not_found_on_device",
        `未能在手机桌面或聚焦搜索中找到 ${catalog.platformName}`,
        false,
      ),
    );
    return {
      ok: false,
      platform,
      platformName: catalog.platformName,
      launched: false,
      screenState: lastState,
      humanGate: null,
      trace,
      error: "app_not_found_on_device",
      message: `未能在手机桌面或聚焦搜索中找到 ${catalog.platformName}，请确认已安装或手动打开该 App。`,
    };
  };

  const searchJobs: PhoneNavigator["searchJobs"] = async (options) => {
    const platform = options.platform;
    const keyword = options.keyword.trim();
    const city = options.city?.trim() || undefined;
    const catalog = PHONE_APP_CATALOG[platform];
    const trace: PhoneActionTraceEntry[] = [];

    const searchText =
      city && !keyword.toLowerCase().includes(city.toLowerCase()) ? `${city} ${keyword}` : keyword;

    const launchRes = await launchApp({
      platform,
      deviceType: options.deviceType,
      serial: options.serial,
      visionModel: options.visionModel,
    });
    trace.push(...launchRes.trace);

    if (!launchRes.ok || !launchRes.launched) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: launchRes.screenState,
        cards: [],
        humanGate: launchRes.humanGate,
        trace,
        error: launchRes.error ?? "launch_failed",
        ...(launchRes.message ? { message: launchRes.message } : {}),
      };
    }
    if (launchRes.humanGate) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: launchRes.screenState,
        cards: [],
        humanGate: launchRes.humanGate,
        trace,
        error: launchRes.humanGate.reason,
      };
    }

    const status = await driver.getStatus();
    const deviceType = options.deviceType ?? status.activeDeviceType ?? undefined;
    const serial = options.serial;

    // Observe & dismiss benign popups
    let { obs, cls } = await dismissBenignPopups(platform, deviceType, serial, trace);
    if (!obs.ok) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: "unknown",
        cards: [],
        humanGate: null,
        trace,
        error: obs.error ?? "observe_failed",
      };
    }
    if (cls.humanGate) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: cls.state,
        cards: [],
        humanGate: cls.humanGate,
        trace,
        error: cls.humanGate.reason,
      };
    }

    // Exit detail page if currently inside a single job detail (edge-back -> top-left '<' chevron -> VLM)
    if (cls.state === "target_app_job_detail") {
      await driver.key({ key: "back", deviceType, serial });
      trace.push(makeTrace("navigating_tab", "exit_detail", "从职位详情返回职位列表", true));
      if (settleMs > 0) await sleep(settleMs);
      ({ obs, cls } = await dismissBenignPopups(platform, deviceType, serial, trace));

      if (obs.ok && cls.state === "target_app_job_detail") {
        const backBtnBlock = obs.blocks.find(
          (b) =>
            b.center[0] <= 0.18 &&
            b.center[1] >= 0.045 &&
            b.center[1] <= 0.13 &&
            /^(?:[<‹×xX✕]|返回|关闭)$/iu.test(cleanText(b.text)),
        );
        const backCenter: [number, number] = backBtnBlock
          ? [roundCoord(backBtnBlock.center[0]), roundCoord(backBtnBlock.center[1])]
          : [0.065, 0.072];
        const backTap = await driver.tap({
          x: backCenter[0],
          y: backCenter[1],
          deviceType,
          serial,
        });
        trace.push(
          makeTrace(
            "navigating_tab",
            "tap_top_left_back",
            "侧滑返回未退出详情页，补点左上角返回按钮",
            backTap.ok,
          ),
        );
        if (settleMs > 0) await sleep(settleMs);
        ({ obs, cls } = await dismissBenignPopups(platform, deviceType, serial, trace));
      }

      if (obs.ok && cls.state === "target_app_job_detail" && deps.visionAdvisor && obs.imagePath) {
        const diag = await deps.visionAdvisor.diagnoseStuckScreen({
          imagePath: obs.imagePath,
          blocks: obs.blocks,
          platform,
          goal: "exit_detail",
          settings: options.visionModel,
        });
        if (diag.action.kind === "tap") {
          await driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
          trace.push(
            makeTrace(
              "navigating_tab",
              "vlm_exit_detail",
              `视觉模型（${diag.modelName ?? "VLM"}）引导退出详情页：${diag.action.reason}`,
              true,
            ),
          );
          if (settleMs > 0) await sleep(settleMs);
          ({ obs, cls } = await dismissBenignPopups(platform, deviceType, serial, trace));
        }
      }
    }

    // Switch to Jobs tab if currently on wrong tab (e.g. 消息 / 我的 / Home)
    if (cls.state === "target_app_wrong_tab") {
      const tabCenter = cls.jobTabTarget?.center ?? [0.12, 0.94];
      const tabName = cls.jobTabTarget?.text ?? catalog.jobTabs[0] ?? "职位";
      const tabTap = await driver.tap({
        x: tabCenter[0],
        y: tabCenter[1],
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          "navigating_tab",
          "switch_job_tab",
          `自动从非职位页切换至「${tabName}」标签`,
          tabTap.ok,
        ),
      );
      if (settleMs > 0) await sleep(settleMs);
      ({ obs, cls } = await dismissBenignPopups(platform, deviceType, serial, trace));
      if (cls.humanGate) {
        return {
          ok: false,
          platform,
          keyword,
          ...(city ? { city } : {}),
          screenState: cls.state,
          cards: [],
          humanGate: cls.humanGate,
          trace,
          error: cls.humanGate.reason,
        };
      }
    }

    // Skip redundant re-entry if currentQueryText already matches keyword/searchText
    if (
      cls.state === "target_app_job_list" &&
      cls.currentQueryText &&
      (cls.currentQueryText.toLowerCase() === searchText.toLowerCase() ||
        cls.currentQueryText.toLowerCase() === keyword.toLowerCase())
    ) {
      trace.push(
        makeTrace(
          "searching",
          "query_already_active",
          `当前已是「${cls.currentQueryText}」搜索结果，跳过重复输入`,
          true,
        ),
      );
      return {
        ok: true,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: cls.state,
        cards: obs.cards,
        humanGate: null,
        trace,
      };
    }

    // Tap search bar unless already on search input screen
    if (cls.state !== "target_app_search_input") {
      const targetCenter = cls.searchBarTarget?.center ?? catalog.fallbackSearchTap;
      const tapRes = await driver.tap({
        x: targetCenter[0],
        y: targetCenter[1],
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          "searching",
          "tap_search_bar",
          `点击搜索入口准备检索「${searchText}」`,
          tapRes.ok,
        ),
      );
      if (!tapRes.ok) {
        return {
          ok: false,
          platform,
          keyword,
          ...(city ? { city } : {}),
          screenState: cls.state,
          cards: obs.cards,
          humanGate: null,
          trace,
          error: tapRes.error ?? "tap_search_bar_failed",
        };
      }
      if (settleMs > 0) await sleep(settleMs);
    }

    // Clear input and type keyword with submit
    // On iOS Continuity, pure ASCII queries use mode: "unicode" (direct ANSI HID keycodes) so search works even when Universal Clipboard is off.
    const isPureAsciiQuery = /^[\x20-\x7E]+$/.test(searchText);
    await driver.key({ key: "clear", deviceType, serial });
    const typeRes = await driver.type({
      text: searchText,
      submit: true,
      ...(deviceType === "ios-continuity" && isPureAsciiQuery ? { mode: "unicode" as const } : {}),
      deviceType,
      serial,
    });
    trace.push(
      makeTrace(
        "searching",
        "type_search_keyword",
        `已输入关键词「${searchText}」并提交搜索`,
        typeRes.ok,
      ),
    );
    if (!typeRes.ok) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: "target_app_search_input",
        cards: [],
        humanGate: null,
        trace,
        error: typeRes.error ?? "type_keyword_failed",
      };
    }
    if (searchSettleMs > 0) await sleep(searchSettleMs);

    // Observe post-search state; handle iOS Pinyin candidate bar commit + explicit "搜索" submit button
    let after = await dismissBenignPopups(platform, deviceType, serial, trace);
    if (
      deviceType === "ios-continuity" &&
      after.obs.ok &&
      after.obs.blocks.some(
        (b) => b.center[1] >= 0.8 && PINYIN_CANDIDATE_BAR_RE.test(cleanText(b.text)),
      )
    ) {
      await driver.key({ key: "enter", deviceType, serial });
      trace.push(
        makeTrace("searching", "commit_pinyin_search", "检测到拼音候选栏，提交搜索词", true),
      );
      if (searchSettleMs > 0) await sleep(Math.min(searchSettleMs, 400));
      after = await dismissBenignPopups(platform, deviceType, serial, trace);
      if (after.obs.ok && after.cls.state === "target_app_search_input" && !after.cls.submitSearchTarget) {
        await driver.key({ key: "enter", deviceType, serial });
        if (searchSettleMs > 0) await sleep(searchSettleMs);
        after = await dismissBenignPopups(platform, deviceType, serial, trace);
      }
    }
    if (after.obs.ok && after.cls.state === "target_app_search_input" && after.cls.submitSearchTarget) {
      const submitTap = await driver.tap({
        x: after.cls.submitSearchTarget.center[0],
        y: after.cls.submitSearchTarget.center[1],
        deviceType,
        serial,
      });
      trace.push(
        makeTrace(
          "searching",
          "tap_submit_search",
          `点击「${after.cls.submitSearchTarget.text}」按钮确认搜索`,
          submitTap.ok,
        ),
      );
      if (searchSettleMs > 0) await sleep(searchSettleMs);
      after = await dismissBenignPopups(platform, deviceType, serial, trace);
    }

    // Anti-stuck search recovery: tap first autocomplete suggestion row OR invoke Multimodal VLM if still stuck on search input!
    if (after.obs.ok && after.cls.state === "target_app_search_input") {
      const suggestionBlock = after.obs.blocks.find((b) => {
        if (b.center[1] < 0.14 || b.center[1] > 0.34) return false;
        const t = cleanText(b.text);
        if (!t || SEARCH_INPUT_CUE_RE.test(t) || STATUS_BAR_NOISE_RE.test(t)) return false;
        if (isForbiddenWriteActionText(t).blocked) return false;
        return (
          t.toLowerCase().includes(keyword.toLowerCase()) ||
          (city ? t.toLowerCase().includes(city.toLowerCase()) : false)
        );
      });
      if (suggestionBlock) {
        const sugTap = await driver.tap({
          x: roundCoord(suggestionBlock.center[0]),
          y: roundCoord(suggestionBlock.center[1]),
          deviceType,
          serial,
        });
        trace.push(
          makeTrace(
            "searching",
            "tap_search_suggestion",
            `搜索页仍未跳转，点击联想词「${cleanText(suggestionBlock.text)}」进入列表`,
            sugTap.ok,
          ),
        );
        if (searchSettleMs > 0) await sleep(searchSettleMs);
        after = await dismissBenignPopups(platform, deviceType, serial, trace);
      }
    }

    if (
      after.obs.ok &&
      after.cls.state !== "target_app_job_list" &&
      !after.cls.humanGate &&
      deps.visionAdvisor &&
      after.obs.imagePath
    ) {
      const diag = await deps.visionAdvisor.diagnoseStuckScreen({
        imagePath: after.obs.imagePath,
        blocks: after.obs.blocks,
        platform,
        goal: after.cls.state === "target_app_search_input" ? "submit_search" : "reach_job_list",
        keyword,
        ...(city ? { city } : {}),
        settings: options.visionModel,
      });
      if (diag.action.kind === "pause_human") {
        return {
          ok: false,
          platform,
          keyword,
          ...(city ? { city } : {}),
          screenState: diag.action.gateReason === "device_locked" ? "device_locked" : "human_gate",
          cards: [],
          humanGate: {
            reason: diag.action.gateReason,
            matchedText: diag.action.reason,
            confidence: 0.9,
          },
          trace,
          error: diag.action.gateReason,
        };
      }
      if (diag.action.kind === "tap") {
        await driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
        trace.push(
          makeTrace(
            "searching",
            "vlm_unstuck_search",
            `视觉模型（${diag.modelName ?? "VLM"}）执行脱困动作：${diag.action.reason}`,
            true,
          ),
        );
        if (searchSettleMs > 0) await sleep(searchSettleMs);
        after = await dismissBenignPopups(platform, deviceType, serial, trace);
      } else if (diag.action.kind === "enter") {
        await driver.key({ key: "enter", deviceType, serial });
        trace.push(
          makeTrace(
            "searching",
            "vlm_unstuck_enter",
            `视觉模型（${diag.modelName ?? "VLM"}）触发回车提交：${diag.action.reason}`,
            true,
          ),
        );
        if (searchSettleMs > 0) await sleep(searchSettleMs);
        after = await dismissBenignPopups(platform, deviceType, serial, trace);
      } else if (diag.action.kind === "back") {
        await driver.key({ key: "back", deviceType, serial });
        trace.push(
          makeTrace(
            "searching",
            "vlm_unstuck_back",
            `视觉模型（${diag.modelName ?? "VLM"}）触发返回恢复：${diag.action.reason}`,
            true,
          ),
        );
        if (searchSettleMs > 0) await sleep(searchSettleMs);
        after = await dismissBenignPopups(platform, deviceType, serial, trace);
      }
    }

    if (!after.obs.ok) {
      return {
        ok: false,
        platform,
        keyword,
        ...(city ? { city } : {}),
        screenState: "unknown",
        cards: [],
        humanGate: null,
        trace,
        error: after.obs.error ?? "search_observe_failed",
      };
    }

    return {
      ok: !after.cls.humanGate,
      platform,
      keyword,
      ...(city ? { city } : {}),
      screenState: after.cls.state,
      cards: after.obs.cards,
      humanGate: after.cls.humanGate,
      trace,
      ...(after.cls.humanGate ? { error: after.cls.humanGate.reason } : {}),
    };
  };

  return {
    discoverApps,
    launchApp,
    searchJobs,
  };
}
