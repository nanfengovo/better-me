import { PHONE_APP_CATALOG } from "./app-catalog.js";
import type { PhoneDriver } from "./driver.js";
import {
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
  type PhoneObserveResult,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhoneScreenState,
  type PhoneHumanGate,
} from "./types.js";
import type { PhoneVisionAdvisor } from "./vision-advisor.js";

export const BENIGN_DISMISS_BTN_RE =
  /^(?:跳过(?:\s*\d+\s*s?)?|跳过广告|稍后再说|以后再说|暂不更新|下次再说|暂不允许|不允许|拒绝|我知道了|知道了|关闭|残忍拒绝|暂不开启|暂不设置|暂不切换|取消切换|不用了|下次吧|skip(?:\s*\d+\s*s?)?|not\s+now|later|dismiss|no\s+thanks|don'?t\s+allow)$/iu;

export const SKIP_SPLASH_RE = /^(?:跳过(?:\s*\d+\s*s?)?|跳过广告|skip(?:\s*\d+\s*s?)?)$/iu;

export const BENIGN_MODAL_CUE_RE =
  /新版本|版本更新|发现新版本|立即更新|升级|开启通知|推送通知|通知权限|定位权限|位置权限|开启定位|切换城市|当前定位|青少年模式|个性化推荐|权限|广告|倒计时|允许.*发送|允许.*访问|更新提示|开启消息通知|隐私政策摘要|update\s+available|new\s+version|notifications?|would\s+like\s+to\s+send|allow\s+.+\s+to\s+use/iu;

export const SPOTLIGHT_SECTION_RE =
  /^(?:最佳搜索结果|最佳匹配|top\s+hit|建议|siri\s*建议|siri\s+suggestions?|在\s*app\s*中搜索|搜索\s*app\s*store|在\s*app\s*store\s*中搜索|显示更多结果|search\s+web|网页搜索|来自\s*app\s*的建议|应用程序|applications)$/iu;

export const SPOTLIGHT_STORE_SECTION_RE =
  /^(?:app\s*store|搜索\s*app\s*store|在\s*app\s*store\s*中搜索|在\s*app\s*中搜索|搜索[“"']?地图[”"']?|网页搜索|search\s+web|网页|web\s+results?)$/iu;

export const SPOTLIGHT_SUGGESTION_SECTION_RE =
  /^(?:建议|siri\s*建议|siri\s+suggestions?|来自\s*app\s*的建议)$/iu;

export const SPOTLIGHT_APP_SECTION_RE = /^(?:最佳搜索结果|最佳匹配|top\s+hit|应用程序|applications)$/iu;

export const SPOTLIGHT_DOWNLOAD_BTN_RE =
  /^(?:获取|get|下载|云端下载|安装|install|重新下载)$/iu;

export const SPOTLIGHT_OPEN_BTN_RE = /^(?:打开|open)$/iu;

export const SPOTLIGHT_NON_APP_SECTION_RE =
  /^(?:备忘录|邮件|信息|文件|文稿|icloud(?:\s*云盘|\s*drive)?|日历|照片|词典|notes|mail|messages|files|documents|calendar|photos|dictionary)$/iu;

export const SPOTLIGHT_NO_RESULTS_RE = /^(?:无结果|没有结果|no\s+results?)$/iu;

// Require em-dash '—'/'一' OR explicit '打开/Open' suffix so English hyphenated words on a wallpaper NEVER match!
export const SPOTLIGHT_BOTTOM_BAR_HINT_RE =
  /^(?:[\u4e00-\u9fa5a-z0-9._+-]{1,28}\s*[—一]\s*(?:打开|open|[\u4e00-\u9fa5a-z0-9]{2,16})|.+\s*[—一-]\s*(?:打开|open))$/iu;

// Require text after the index. Allow merged OCR ("2猎聘") and spaced numeric prefixes ("1 51job").
export const PINYIN_CANDIDATE_BAR_RE = /^[12](?:\s+\d*)?\p{L}/u;

export const IOS_HOME_WIDGET_OR_APP_RE =
  /^(?:备忘录|电池|日历|今天无日程|照片|相册|facetime\s*通话|facetime|邮件|提醒事项|天气|时钟|设置|app\s*store|safari|safari\s*浏览器|健康|地图|文件|信息|电话|相机|音乐|播客|钱包|快捷指令|图书|股市|查找|家庭|语音备忘录|计算器|指南针|测量|翻译|无边记|notes|battery|calendar|no\s+events\s+today|photos|mail|reminders|weather|clock|settings|health|maps|files|messages|phone|camera|music)$/iu;

export const JOB_DETAIL_HEADING_RE =
  /^(?:职位描述|岗位职责|主要职责|任职要求|职位信息|职责描述|工作地点|上班地址|职位详情|岗位要求|about\s+the\s+job|job\s+description|responsibilities|qualifications)$/iu;

export const JOB_DETAIL_BOTTOM_CTA_RE =
  /^(?:立即沟通|继续沟通|投递简历|立即投递|一键投递|立即申请|申请职位|打招呼|聊一聊|easy\s+apply|apply\s+now)$/iu;

export const SEARCH_INPUT_CUE_RE =
  /^(?:历史搜索|热门搜索|最近搜索|搜索历史|猜你想搜|大家都在搜|清空历史|recent\s+searches?|popular\s+searches?|try\s+searching\s+for)$/iu;

export const WRONG_TAB_MESSAGE_CUE_RE =
  /^(?:新招呼|未读|沟通中|看过我|对我感兴趣|全部消息|全部聊天|聊天|互动|messaging|focused|other)$/iu;

export function hasMessageComposer(blocks: readonly PhoneOcrBlock[]): boolean {
  return blocks.some(({ text, center: [, y] }) => {
    const label = cleanText(text);
    return /^(?:聊天记录|搜索聊天记录)$/u.test(label) ||
      (y > 0.4 && /^(?:发送|发消息|输入消息.*|常用语|说点什么.*|send|type a message.*)$/iu.test(label));
  });
}

export const WRONG_TAB_PROFILE_CUE_RE =
  /^(?:在线简历|附件简历|沟通过|待面试|已投递|我的收藏|求职意向|我的简历|个人中心|简历刷新|求职助手|view\s+profile|my\s+items)$/iu;

export const WRONG_TAB_FEED_CUE_RE =
  /^(?:start\s+a\s+post|invitations?|manage\s+my\s+network|comment|repost|like|发动态|关注的人|推荐动态)$/iu;

export const STATUS_BAR_NOISE_RE =
  /^(?:\d{1,2}:\d{2}|5G|4G|LTE|Wi-?Fi|\d{1,3}%|[×xX✕✖]|<|‹|›|\.\.\.|•••|取消|cancel|搜索|search|筛选|推荐|附近|最新|综合|全部|位置|城市|薪资|经验|学历)$/iu;

export const SALARY_CUE_RE =
  /(?:\d{1,3}(?:\.\d)?\s*[-–—~至]\s*\d{1,3}(?:\.\d)?\s*(?:[Kk](?![Bb]\b)|[万Ww])|¥\s*\d|\$\s*\d{2,3}(?:[Kk](?![Bb]\b))?|面议)/iu;

export const HOME_LIBRARY_RE = /^(?:app\s*资源库|app\s*library)$/iu;
export const IOS_JIGGLE_EDIT_RE = /^(?:编辑|edit)$/iu;
export const IOS_JIGGLE_DONE_RE = /^(?:完成|done)$/iu;
export const CONTINUITY_RECONNECT_BTN_RE =
  /^(?:连接|重新连接|再试一次|重试|connect|reconnect|try\s+again)$/iu;

function hasBossTitle(blocks: readonly PhoneOcrBlock[]) {
  return blocks.some(b => b.center[1] < 0.11 && Math.abs(b.center[0] - 0.5) < 0.12 &&
    /^boss\s*直聘$/iu.test(cleanText(b.text)));
}

// The search results have a Jobs / Companies tab row instead of a bottom
// navigation bar. Numbers on the last card can look like IME suggestions.
export function bossResultsQuery(blocks: readonly PhoneOcrBlock[]) {
  if (!hasBossTitle(blocks)) return;
  return jobsTabQuery(blocks);
}

function jobsTabQuery(blocks: readonly PhoneOcrBlock[]) {
  const jobs = blocks.find(b => b.center[0] < 0.19 && b.center[1] > 0.14 &&
    b.center[1] < 0.22 && cleanText(b.text) === "职位");
  if (!jobs || !blocks.some(b => b.center[0] > jobs.center[0] && b.center[0] < 0.38 &&
      Math.abs(b.center[1] - jobs.center[1]) < 0.012 && cleanText(b.text) === "公司")) return;
  return blocks.find(b => b.center[0] > 0.13 && b.center[0] < 0.76 &&
    Math.abs(b.center[1] - (jobs.center[1] - 0.052)) < 0.015 && !STATUS_BAR_NOISE_RE.test(cleanText(b.text)));
}

// 51job search results share the Jobs/Companies row, but a recommendation
// tab or a grey placeholder alone must never be treated as a submitted query.
export function job51ResultsHeader(blocks: readonly PhoneOcrBlock[]) {
  if (!blocks.some(b => b.center[1] < .11 && Math.abs(b.center[0] - .5) < .12 &&
      /^(?:前程无忧|51\s*job)$/iu.test(cleanText(b.text)))) return;
  const query = jobsTabQuery(blocks);
  if (!query) return;
  const filters = blocks.filter(b => Math.abs(b.center[1] - query.center[1] - .102) < .018);
  if (!filters.some(b => b.center[0] > .32 && /^(?:综合排序|筛选)/u.test(cleanText(b.text)))) return;
  const place = filters.find(b => b.center[0] < .22);
  // Vision sometimes reads the dropdown as punctuation and merges the next filter.
  const city = place && cleanText(place.text).replace(/\s*[、▴▾▼▽～]?\s*(?:行业[、▴▾▼▽～]?)?$/u, "");
  return { query: cleanText(query.text), city };
}

// BOSS uses a two-line search box on smaller iPhones. Topics below look like
// a home-screen icon grid. Require both the app header and aligned controls.
export function bossSearchLayout(blocks: readonly PhoneOcrBlock[]) {
  if (!hasBossTitle(blocks)) return null;
  const submit = blocks.find(b => b.center[0] > 0.74 && b.center[1] > 0.15 && b.center[1] < 0.22 &&
    cleanText(b.text) === "搜索");
  const history = blocks.some(b => b.center[1] > 0.21 && cleanText(b.text) === "历史搜索");
  const discovery = blocks.some(b => cleanText(b.text) === "搜索发现");
  // The hardware keyboard's inline candidate strip can cover the entire
  // submit row. Never infer the position of an obscured Search button.
  if (!submit) {
    const candidate = blocks.find(b => b.center[0] > 0.2 && b.center[0] < 0.58 &&
      b.center[1] > 0.16 && b.center[1] < 0.21 && /^1\s+\S/u.test(cleanText(b.text)));
    if (!candidate) return null;
    const second = blocks.some(b => b.center[0] > 0.5 && b.center[0] < 0.85 &&
      Math.abs(b.center[1] - candidate.center[1]) < 0.012 && /^2(?:\s|$)/u.test(cleanText(b.text)));
    const candidateText = cleanText(candidate.text).replace(/^1\s+/u, "").toLowerCase();
    const exactField = blocks.some(b => b.center[0] > 0.13 && b.center[0] < 0.78 &&
      Math.abs(b.center[1] - candidate.center[1] + 0.038) < 0.015 &&
      cleanText(b.text).replace(/^[‹<〈]|[|｜]$/gu, "").toLowerCase() === candidateText);
    if (!second && !exactField) return null;
    if (!(history && discovery) && !blocks.some(b => b.center[1] > 0.22 && cleanText(b.text) === "职位")) return null;
    return { fieldY: candidate.center[1] - 0.038, showingSuggestions: false, candidate };
  }
  const modeToggle = blocks.some(b => b.center[0] < 0.44 && Math.abs(b.center[1] - submit.center[1]) < 0.014 &&
    /闪闪|^ai\s*问/iu.test(cleanText(b.text)));
  if (!modeToggle && !(history && discovery)) return null;
  return { fieldY: submit.center[1] - 0.04, showingSuggestions: history && discovery };
}

export const MAX_HOME_SWEEP_PAGES = 16;
export const HOME_GRID_COL_CENTERS = [0.155, 0.385, 0.615, 0.845] as const;
export const MAX_SWEEP_VLM_CALLS = 2;
export const MAX_SWEEP_BUDGET_MS = 32_000;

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

// Vision can suggest a control. The current frame decides whether it is
// still a valid navigation target when the suggestion arrives.
export function matchesNavigationControl(
  page: ScreenStateClassification,
  point: { x: number; y: number },
): boolean {
  if (page.humanGate) return false;
  if (page.state === "target_app_job_detail") {
    return point.x <= 0.18 && point.y >= 0.045 && point.y <= 0.13;
  }
  const target = page.state === "target_app_wrong_tab" ? page.jobTabTarget
    : page.state === "benign_popup" ? page.dismissTarget : undefined;
  return !!target && Math.abs(point.x - target.center[0]) < 0.04 && Math.abs(point.y - target.center[1]) < 0.025;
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

export interface PhoneNavigatorContext {
  readonly driver: PhoneDriver;
  readonly visionAdvisor?: PhoneVisionAdvisor;
  readonly sleep: (ms: number) => Promise<void>;
  readonly settleMs: number;
  readonly launchSettleMs: number;
  readonly searchSettleMs: number;
  readonly reconnectSettleMs: number;
  readonly now: () => Date;
  makeTrace: (phase: PhoneCollectPhase, action: string, detail: string, ok: boolean) => PhoneActionTraceEntry;
}

export function createNavigatorContext(deps: PhoneNavigatorDeps): PhoneNavigatorContext {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? (() => new Date());
  return {
    driver: deps.driver,
    visionAdvisor: deps.visionAdvisor,
    sleep,
    settleMs: deps.settleMs ?? 280,
    launchSettleMs: deps.launchSettleMs ?? 700,
    searchSettleMs: deps.searchSettleMs ?? 700,
    reconnectSettleMs: deps.reconnectSettleMs ?? 2200,
    now,
    makeTrace: (phase, action, detail, ok) => ({
      at: now().toISOString(),
      phase,
      action,
      detail,
      ok,
    }),
  };
}

export function cleanText(raw: string): string {
  return raw.replace(/[\u200B-\u200D\uFEFF]/gu, "").replace(/\s+/gu, " ").trim();
}

export function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function roundCoord(v: number): number {
  return Number(clamp(v, 0, 1).toFixed(4));
}

// Scrolled job details can contain many short, scattered OCR tokens and no salary.
export function hasRecruitmentDetailChrome(blocks: readonly PhoneOcrBlock[]): boolean {
  return blocks.some((block) =>
    block.center[1] >= 0.12 && block.center[1] < 0.82 &&
    JOB_DETAIL_HEADING_RE.test(cleanText(block.text).replace(/[:：]$/u, "")),
  ) && blocks.some((block) =>
    block.center[1] >= 0.82 && JOB_DETAIL_BOTTOM_CTA_RE.test(cleanText(block.text)),
  );
}

export function hasBottomRecruitmentTabBar(blocks: readonly PhoneOcrBlock[]): boolean {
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

export function extractHomePageSignature(blocks: readonly PhoneOcrBlock[]): Set<string> {
  const sig = new Set<string>();
  for (const b of blocks) {
    if (b.center[1] < 0.12 || b.center[1] > 0.83) continue;
    const t = cleanText(b.text).toLowerCase();
    if (!t || t.length < 2 || t.length > 24 || STATUS_BAR_NOISE_RE.test(t)) continue;
    sig.add(t);
  }
  return sig;
}

export function isSameHomePagePerceptually(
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

export function snapToHomeGridCol(x: number): number {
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

export function hasPinyinCandidateBar(blocks: readonly PhoneOcrBlock[]): boolean {
  return blocks.some(
    (b) =>
      b.center[1] >= 0.83 &&
      b.center[1] <= 0.91 &&
      PINYIN_CANDIDATE_BAR_RE.test(cleanText(b.text)),
  );
}
