import { PHONE_APP_CATALOG } from "./app-catalog.js";
import { runDiscoverApps } from "./app-discovery.js";
import { runLaunchApp } from "./app-launcher.js";
import { isExpectedCandidate, planIosSearchRepair } from "./ios-search-input.js";
import {
  bossResultsQuery,
  bossSearchLayout,
  job51ResultsHeader,
  cleanText,
  createNavigatorContext,
  hasPinyinCandidateBar,
  matchesNavigationControl,
  roundCoord,
  SALARY_CUE_RE,
  SEARCH_INPUT_CUE_RE,
  STATUS_BAR_NOISE_RE,
  WRONG_TAB_MESSAGE_CUE_RE,
  type ScreenStateClassification,
  type PhoneNavigator,
  type PhoneNavigatorContext,
  type PhoneNavigatorDeps,
} from "./navigator-types.js";
import { guardDiscoveryAdapter } from "./discovery-operations.js";
import { isForbiddenWriteActionText } from "./platform-parsers.js";
import { classifyScreenState, dismissBenignPopups } from "./screen-classifier.js";
import type {
  PhoneActionTraceEntry,
  PhoneAppSearchOptions,
  PhoneAppSearchResult,
  PhoneHumanGate,
  PhoneOcrBlock,
  PhoneObserveResult,
  PhonePlatform,
  PhoneScreenState,
} from "./types.js";

export interface PostActionObservationSnapshot {
  ok: boolean;
  sha256?: string;
  screenshotSha256?: string;
  blocks: readonly PhoneOcrBlock[];
}

export interface PostActionReflectionResult {
  status: "progressed" | "stuck_zero_delta" | "unexpected_modal" | "human_gate_required";
  screenState: PhoneScreenState;
  zeroDelta: boolean;
  nextUnchangedStreak: number;
  modalDetected: boolean;
  needsHumanGate: boolean;
  humanGate: PhoneHumanGate | null;
  recoveryAction: "continue" | "dismiss_modal" | "vlm_or_back_recovery" | "pause_human";
  reason: string;
}

const MODAL_OVERLAY_CUE_RE = /(?:隐私|用户协议|允许|权限|立即更新|版本升级|暂不|跳过广告|关闭弹窗|开启通知)/u;
const REFLECTION_GATE_CUE_RE = /(?:请登录|扫码登录|验证码|短信验证|滑动验证|安全验证|人机验证|captcha|verify\s+you\s+are\s+human|sign\s+in|log\s+in)/iu;

function observationsHaveZeroDelta(beforeObs: PostActionObservationSnapshot, afterObs: PostActionObservationSnapshot): boolean {
  if (!beforeObs.ok || !afterObs.ok) return false;
  const beforeHash = beforeObs.screenshotSha256 ?? beforeObs.sha256;
  const afterHash = afterObs.screenshotSha256 ?? afterObs.sha256;
  if (beforeHash && afterHash) return beforeHash === afterHash;
  if (beforeObs.blocks.length !== afterObs.blocks.length || afterObs.blocks.length === 0) return false;
  return beforeObs.blocks.every((block, idx) => {
    const other = afterObs.blocks[idx];
    return other !== undefined && cleanText(block.text) === cleanText(other.text);
  });
}

/** R-07: Post-action visual reflection detecting zero-delta stuck screens (>=2), modals, or login/CAPTCHA gates. */
export function evaluatePostActionReflection(
  beforeObs: PostActionObservationSnapshot,
  afterObs: PostActionObservationSnapshot,
  action: { kind: string; detail?: string },
  options: { unchangedStreak?: number; targetPlatform?: PhonePlatform } = {},
): PostActionReflectionResult {
  const cls = classifyScreenState(afterObs.blocks, options.targetPlatform);
  const joined = afterObs.blocks.map((b) => cleanText(b.text)).filter(Boolean).join(" ");
  if (cls.humanGate || REFLECTION_GATE_CUE_RE.test(joined)) {
    const humanGate: PhoneHumanGate = cls.humanGate ?? {
      reason: /captcha|人机|安全验证|滑动验证/iu.test(joined) ? "captcha" : "login",
      matchedText: joined.slice(0, 120),
      confidence: 0.9,
    };
    return { status: "human_gate_required", screenState: cls.state === "device_locked" ? "device_locked" : "human_gate", zeroDelta: false, nextUnchangedStreak: 0, modalDetected: false, needsHumanGate: true, humanGate, recoveryAction: "pause_human", reason: `Detected ${humanGate.reason} after ${action.kind}.` };
  }
  if (cls.state === "benign_popup" || MODAL_OVERLAY_CUE_RE.test(joined)) {
    return { status: "unexpected_modal", screenState: cls.state, zeroDelta: false, nextUnchangedStreak: 0, modalDetected: true, needsHumanGate: false, humanGate: null, recoveryAction: "dismiss_modal", reason: `Detected unexpected modal overlay after ${action.kind}.` };
  }
  const zeroDelta = observationsHaveZeroDelta(beforeObs, afterObs);
  const nextUnchangedStreak = zeroDelta ? (options.unchangedStreak ?? 0) + 1 : 0;
  if (nextUnchangedStreak >= 2) {
    return { status: "stuck_zero_delta", screenState: cls.state, zeroDelta: true, nextUnchangedStreak, modalDetected: false, needsHumanGate: false, humanGate: null, recoveryAction: "vlm_or_back_recovery", reason: `Screen unchanged for ${nextUnchangedStreak} actions after ${action.kind}.` };
  }
  return { status: "progressed", screenState: cls.state, zeroDelta, nextUnchangedStreak, modalDetected: false, needsHumanGate: false, humanGate: null, recoveryAction: "continue", reason: `Action ${action.kind} progressed to ${cls.state}.` };
}

function normalizeSearchText(value: string) {
  // A missing space can mean that the IME consumed it to commit a word.
  // Preserve word boundaries and distinguish a full-width period from ".".
  return cleanText(value.normalize("NFC")).toLowerCase();
}

function fieldText(blocks: readonly PhoneOcrBlock[], platform: PhonePlatform) {
  const catalog = PHONE_APP_CATALOG[platform];
  const editor = platform === "boss" ? bossSearchLayout(blocks) : null;
  return blocks
    .filter(({ center: [x, y] }) => editor
      ? Math.abs(y - editor.fieldY) < 0.018 && x > 0.13 && x < 0.86
      : y >= 0.043 && y <= 0.145 && x >= 0.07 && x <= 0.79)
    .filter(({ text }) => {
      const label = cleanText(text);
      return !STATUS_BAR_NOISE_RE.test(label) && !catalog.inAppBrandRegex.test(label) &&
        !SEARCH_INPUT_CUE_RE.test(label) && !catalog.searchPlaceholders.some(p => label.toLowerCase() === p.toLowerCase()) &&
        !/^(?:搜索职位[、/， ]*公司.*|请输入职位.*|搜职位.*|搜索职位或公司.*|返回|🔍|←)$/u.test(label);
    })
    .sort((a, b) => a.center[0] - b.center[0])
    .map(({ text }) => normalizeSearchText(text)).join("").replace(/^[‹<〈＜]\s*|[|｜]$/gu, "");
}

function hasChatControls(blocks: readonly PhoneOcrBlock[]) {
  return blocks.some(({ text }) => {
    const label = cleanText(text);
    return WRONG_TAB_MESSAGE_CUE_RE.test(label) || isForbiddenWriteActionText(label).blocked ||
      label === "消息";
  });
}

// An app name on a home screen, a search icon on a list and a keyboard in a
// chat are all insufficient. Require the app and active job-search controls.
function isSearchEditor(obs: PhoneObserveResult, cls: ScreenStateClassification, platform: PhonePlatform) {
  if (!obs.ok || obs.humanGate || cls.state !== "target_app_search_input" || cls.detectedPlatform !== platform ||
      obs.cards.length || cls.jobTabTarget || hasChatControls(obs.blocks)) return false;
  if (platform === "boss" && bossSearchLayout(obs.blocks)) return true;
  const hasSearchControls = cls.submitSearchTarget ||
    obs.blocks.some(b => b.center[1] < 0.17 && /^(?:取消|cancel)$/iu.test(cleanText(b.text)));
  const hasField = obs.blocks.some(b => b.center[1] >= 0.043 && b.center[1] < 0.15 &&
    b.center[0] < 0.79 && !PHONE_APP_CATALOG[platform].inAppBrandRegex.test(cleanText(b.text)) &&
    !STATUS_BAR_NOISE_RE.test(cleanText(b.text)));
  return Boolean(hasSearchControls && (hasField || obs.blocks.some(b => SEARCH_INPUT_CUE_RE.test(cleanText(b.text)))));
}

function showsSearchResults(obs: PhoneObserveResult, cls: ScreenStateClassification, platform: PhonePlatform, query: string, city?: string) {
  if (!obs.ok || obs.humanGate || cls.state !== "target_app_job_list" || cls.detectedPlatform !== platform) return false;
  if (platform === "boss") {
    // A saved position tab can have the exact same title as the requested keyword.
    const chips = new Set(obs.blocks.filter(b => b.center[1] < 0.23).map(b => cleanText(b.text)));
    if (PHONE_APP_CATALOG.boss.inAppFilterChips.every(chip => chips.has(chip))) return false;
  }
  const results51 = platform === "51job" ? job51ResultsHeader(obs.blocks) : undefined;
  if (results51?.city && city && results51.city !== city) return false;
  const expected = normalizeSearchText(query);
  const header = obs.blocks.filter(b => b.center[1] >= 0.043 && b.center[1] <= 0.145 && b.center[0] < 0.82);
  const queryMatches = (results51 && normalizeSearchText(results51.query) === expected) ||
    header.some(b => normalizeSearchText(b.text) === expected) ||
    fieldText(header, platform) === expected;
  const listEvidence = obs.cards.length > 0 || obs.blocks.some(b => b.center[1] > 0.14 &&
    (SALARY_CUE_RE.test(b.text) || /暂无.*职位|没有找到.*职位|未找到.*职位|no jobs found/iu.test(b.text)));
  return queryMatches && listEvidence;
}

export async function runSearchJobs(
  ctx: PhoneNavigatorContext,
  launchApp: PhoneNavigator["launchApp"],
  options: PhoneAppSearchOptions,
): Promise<PhoneAppSearchResult> {
  const platform = options.platform;
  const keyword = options.keyword.trim();
  const city = options.city?.trim() || undefined;
  const catalog = PHONE_APP_CATALOG[platform];
  const trace: PhoneActionTraceEntry[] = [];

  let searchText =
    city && !keyword.toLowerCase().includes(city.toLowerCase()) ? `${city} ${keyword}` : keyword;

  if (!keyword || /[\r\n\t\u2028\u2029]/u.test(searchText) || isForbiddenWriteActionText(searchText).blocked) {
    return { ok: false, platform, keyword, city, screenState: "unknown", cards: [], humanGate: null,
      trace, error: "invalid_search_text", message: "请使用单行的职位搜索词。" };
  }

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

  const status = await ctx.driver.getStatus();
  const deviceType = options.deviceType ?? status.activeDeviceType ?? undefined;
  const serial = options.serial;

  let { obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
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
  if (obs.humanGate || cls.humanGate) {
    const gate = (obs.humanGate ?? cls.humanGate)!;
    return {
      ok: false,
      platform,
      keyword,
      ...(city ? { city } : {}),
      screenState: cls.state,
      cards: [],
      humanGate: gate,
      trace,
      error: gate.reason,
    };
  }

  // Exit detail page if currently inside a single job detail
  if (cls.state === "target_app_job_detail") {
    await ctx.driver.key({ key: "back", deviceType, serial });
    trace.push(ctx.makeTrace("navigating_tab", "exit_detail", "从职位详情返回职位列表", true));
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));

    if (obs.ok && !obs.humanGate && cls.state === "target_app_job_detail") {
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
      const backTap = await ctx.driver.tap({
        x: backCenter[0],
        y: backCenter[1],
        deviceType,
        serial,
      });
      trace.push(
        ctx.makeTrace("navigating_tab", "tap_top_left_back", "侧滑返回未退出详情页，补点左上角返回按钮", backTap.ok),
      );
      if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
      ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));
    }

    if (obs.ok && !obs.humanGate && cls.state === "target_app_job_detail" && ctx.visionAdvisor && obs.imagePath) {
      const diag = await ctx.visionAdvisor.diagnoseStuckScreen({
        imagePath: obs.imagePath,
        blocks: obs.blocks,
        platform,
        goal: "exit_detail",
        settings: options.visionModel,
      });
      if (diag.action.kind === "pause_human") {
        return {
          ok: false, platform, keyword, city, screenState: "human_gate", cards: [], trace,
          humanGate: { reason: diag.action.gateReason, matchedText: diag.action.reason, confidence: 0.9 },
          error: diag.action.gateReason,
        };
      }
      ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));
      if (diag.action.kind === "tap" && obs.ok && !obs.humanGate && cls.state === "target_app_job_detail" &&
          matchesNavigationControl(cls, diag.action)) {
        const tap = await ctx.driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
        trace.push(
          ctx.makeTrace(
            "navigating_tab",
            "vlm_exit_detail",
            `视觉模型（${diag.modelName ?? "VLM"}）引导退出详情页：${diag.action.reason}`,
            tap.ok,
          ),
        );
        if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
        ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));
      }
    }
  }

  // Switch to Jobs tab if currently on wrong tab
  if (obs.ok && !obs.humanGate && cls.state === "target_app_wrong_tab" && cls.jobTabTarget) {
    const tabCenter = cls.jobTabTarget.center;
    const tabName = cls.jobTabTarget.text;
    const tabTap = await ctx.driver.tap({
      x: tabCenter[0],
      y: tabCenter[1],
      deviceType,
      serial,
    });
    trace.push(
      ctx.makeTrace("navigating_tab", "switch_job_tab", `自动从非职位页切换至「${tabName}」标签`, tabTap.ok),
    );
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));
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

  const sameDevice = () => !obs.deviceType || obs.deviceType === deviceType;
  const failure = (error: string, message: string): PhoneAppSearchResult => {
    const humanGate = obs.humanGate ?? cls.humanGate;
    if (!sameDevice()) {
      error = "mirror_window_changed";
      message = "已切换设备，请重新确认手机画面。";
    }
    trace.push(ctx.makeTrace("searching", error, message, false));
    return {
      ok: false, platform, keyword, city, screenState: cls.state, cards: [], humanGate, trace,
      error: humanGate?.reason ?? obs.error ?? error, message,
    };
  };

  const verified = (): PhoneAppSearchResult => {
    if (!sameDevice()) return failure("mirror_window_changed", "已切换设备，请重新确认手机画面。");
    trace.push(ctx.makeTrace("searching", "search_verified", "已核对目标平台、关键词和职位列表", true));
    return { ok: true, platform, keyword, city, screenState: cls.state, cards: obs.cards, humanGate: null, trace,
      ...(searchText !== keyword ? { appliedSearchText: searchText } : {}) };
  };

  const editorVerified = async () => {
    if (!sameDevice() || !isSearchEditor(obs, cls, platform)) return false;
    if (deviceType !== "android-scrcpy" || !ctx.driver.getAndroidForegroundPackage) return true;
    const active = await ctx.driver.getAndroidForegroundPackage(serial);
    return Boolean(active && catalog.androidPackages.includes(active));
  };

  const observe = async (delay: number) => {
    if (delay > 0) await ctx.sleep(delay);
    // No implicit popup taps between editor verification and the next key.
    ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace, undefined, 0));
  };

  // BOSS has a separate city filter here. Continuity forwards physical keys,
  // so a Chinese city in an ASCII query can become unrelated keystrokes.
  // The collector checks location, stack and pay on every individual card.
  const roleOnly = platform === "boss" && deviceType === "ios-continuity" && /^[\x20-\x7e]+$/u.test(keyword);
  let roleQuery = keyword;
  if (/^(?:c#\s+\.net|\.net\s+c#)$/iu.test(keyword)) roleQuery = "C#";
  // A Chinese hardware IME maps a leading period to U+3002.
  if (/^\.net$/iu.test(keyword)) roleQuery = "DOTNET";
  if (roleOnly && bossResultsQuery(obs.blocks)) searchText = roleQuery;
  if (platform === "51job" && deviceType === "ios-continuity" && city) {
    const header = job51ResultsHeader(obs.blocks);
    if (header?.city === city && normalizeSearchText(header.query) === normalizeSearchText(keyword)) {
      searchText = keyword;
    }
  }
  if (!sameDevice()) return failure("mirror_window_changed", "已切换设备，请重新确认手机画面。");
  if (showsSearchResults(obs, cls, platform, searchText, city)) return verified();
  if (obs.ok && !obs.humanGate && cls.state === "target_app_job_list" && cls.detectedPlatform === platform) {
    const [x, y] = cls.searchBarTarget?.center ?? catalog.fallbackSearchTap;
    const tapped = await ctx.driver.tap({ x, y, deviceType, serial });
    trace.push(ctx.makeTrace("searching", "tap_search_bar", "定位职位搜索入口", tapped.ok));
    if (!tapped.ok) return failure(tapped.error ?? "tap_search_bar_failed", "无法打开职位搜索入口。");
    await observe(ctx.settleMs);
    // UI transitions can outlive the tap acknowledgement. Wait once without another tap.
    if (obs.ok && !obs.humanGate && cls.state === "target_app_job_list") await observe(ctx.searchSettleMs);
  }

  if (!(await editorVerified())) {
    return failure("search_editor_unverified", "未确认目标应用的职位搜索框，已暂停输入。");
  }
  // The compact BOSS view can show history and a placeholder without
  // accepting hardware keys. Restore focus on the field row, never a chip.
  const compactEditor = platform === "boss" && deviceType === "ios-continuity" ? bossSearchLayout(obs.blocks) : null;
  if (compactEditor?.showingSuggestions && cls.submitSearchTarget) {
    const focus = await ctx.driver.tap({ x: .37, y: compactEditor.fieldY, deviceType, serial });
    if (!focus.ok) return failure(focus.error ?? "search_focus_failed", "未能聚焦职位搜索框。");
    await observe(ctx.settleMs);
    if (!(await editorVerified()) || !bossSearchLayout(obs.blocks)?.showingSuggestions || !cls.submitSearchTarget) {
      return failure("search_editor_unverified", "聚焦后未确认职位搜索框，已暂停输入。");
    }
  }
  const cleared = await ctx.driver.key({ key: "clear", deviceType, serial });
  if (!cleared.ok) return failure(cleared.error ?? "search_clear_failed", "未能清空职位搜索框。");
  await observe(ctx.settleMs);
  // The empty field shows a grey recommended job, which OCR also reads.
  const layout = platform === "boss" ? bossSearchLayout(obs.blocks) : null;
  if (!(await editorVerified()) || (layout && !cls.submitSearchTarget) ||
      (!layout?.showingSuggestions && fieldText(obs.blocks, platform))) {
    return failure("search_clear_unverified", "未确认职位搜索框已清空，已暂停输入。");
  }
  if (layout && roleOnly) {
    searchText = roleQuery;
    trace.push(ctx.makeTrace("searching", "role_only_search", "按技术方向搜索，逐条核对地点与薪资", true));
  }

  const typed = await ctx.driver.type({
    text: searchText, submit: false, deviceType, serial,
    ...(deviceType === "ios-continuity" ? { mode: "unicode" as const } : {}),
  });
  trace.push(ctx.makeTrace("searching", "type_search_keyword", "已请求输入职位关键词，等待读回核对", typed.ok));
  if (!typed.ok) return failure(typed.error ?? "type_keyword_failed", "职位关键词输入失败。");

  await observe(ctx.settleMs);
  const matchesInput = () => sameDevice() && isSearchEditor(obs, cls, platform)
    && fieldText(obs.blocks, platform) === normalizeSearchText(searchText);
  if (showsSearchResults(obs, cls, platform, searchText, city)) return verified();
  // On small displays a blinking caret can obscure a short token such as
  // C#. Give OCR a fresh frame before retrying any input action.
  const recheckField = async () => {
    const retries = layout ? 3 : 1;
    for (let poll = 0; poll < retries && sameDevice() && !matchesInput(); poll++) {
      // Vision occasionally drops the app title while the inline IME strip
      // is animating. Wait for a verified editor again before any action.
      const pendingCandidate = layout && roleOnly && obs.ok && !obs.humanGate && !cls.humanGate &&
        !cls.detectedPlatform && !obs.cards.length && !hasChatControls(obs.blocks) &&
        (cls.state === "home_screen" || cls.state === "unknown") &&
        obs.blocks.some(b => b.center[0] > .2 && b.center[0] < .58 &&
          Math.abs(b.center[1] - layout.fieldY - .038) < .015 && isExpectedCandidate(cleanText(b.text), searchText));
      if (!isSearchEditor(obs, cls, platform) && !pendingCandidate) break;
      await observe(poll === 0 ? ctx.searchSettleMs : ctx.settleMs);
    }
  };
  await recheckField();
  const repair = layout && roleOnly && !matchesInput() && await editorVerified()
    ? planIosSearchRepair(searchText, fieldText(obs.blocks, platform)) : undefined;
  if (repair) {
    const editKey = ctx.driver.editIosSearchField;
    const corrupt = fieldText(obs.blocks, platform);
    const inputFailure = () => failure("search_input_unrepresentable", "拼音输入纠正后仍无法核对原关键词，已暂停提交。");
    const lostEditor = () => failure(sameDevice() ? "search_editor_unverified" : "mirror_window_changed",
      "输入纠正期间手机或搜索页面已变化，已停止操作。");
    if (!bossSearchLayout(obs.blocks)) return lostEditor();
    if (!editKey) return failure("search_ime_failed", "当前镜像助手无法校正输入法，请手动核对搜索词。");
    trace.push(ctx.makeTrace("searching", "repair_search_input", "检测到拼音输入法改变了句点或空格，分段核对输入", true));
    const reset = await ctx.driver.key({ key: "clear", deviceType, serial });
    if (!reset.ok) return failure(reset.error ?? "search_clear_failed", "未能重新清空职位搜索框。");
    await observe(ctx.settleMs);
    const empty = bossSearchLayout(obs.blocks);
    if (!(await editorVerified()) || !empty) return lostEditor();
    const remaining = fieldText(obs.blocks, platform);
    if (!cls.submitSearchTarget || hasPinyinCandidateBar(obs.blocks) || remaining === corrupt ||
        (!empty.showingSuggestions && remaining)) {
      return failure("search_clear_unverified", "请确认搜索框已清空，输入纠正已暂停。");
    }

    for (const [index, step] of repair.entries()) {
      const applied = step.kind === "text"
        ? await ctx.driver.type({ text: step.text, mode: "unicode", submit: false, deviceType, serial })
        : await editKey(step.key);
      if (!applied.ok) return failure(applied.error ?? "search_ime_failed", "输入纠正操作未完成，请核对手机。");
      const beforePeriod = step.kind === "key" && (step.key === "ArrowLeft" || step.key === "Backspace");
      // Re-read a transient frame once. Never repeat an unacknowledged edit.
      for (let poll = 0; poll < 2; poll++) {
        await observe(poll ? ctx.searchSettleMs : ctx.settleMs);
        const current = bossSearchLayout(obs.blocks);
        if (!(await editorVerified()) || !current) return lostEditor();
        const value = fieldText(obs.blocks, platform);
        const visible = beforePeriod ? value.replace(/[|｜]\.$/u, ".") : value;
        const composing = current.candidate || hasPinyinCandidateBar(obs.blocks) || !cls.submitSearchTarget;
        if (visible === normalizeSearchText(step.expected) && (!composing || index === repair.length - 1)) break;
        if (poll) return inputFailure();
      }
    }
  }
  if (!matchesInput() || !(await editorVerified())) return failure("search_text_unverified", "职位搜索框的内容和目标不一致，已暂停提交。");

  const inline = layout ? bossSearchLayout(obs.blocks)?.candidate : undefined;
  if (deviceType === "ios-continuity" && (inline || hasPinyinCandidateBar(obs.blocks))) {
    const candidate = inline ?? obs.blocks.find(b => b.center[1] >= 0.83 && b.center[1] <= 0.91 &&
      /^1\s+\S/u.test(cleanText(b.text)));
    if (!candidate || !isExpectedCandidate(cleanText(candidate.text), searchText)) {
      return failure("search_ime_unverified", "输入法候选词与目标不一致，已暂停提交。");
    }
    const committed = inline
      ? await ctx.driver.tap({ x: inline.center[0], y: inline.center[1], deviceType, serial })
      : await ctx.driver.editIosSearchField?.("Space");
    if (!committed?.ok) return failure(committed?.error ?? "search_ime_failed", "未能确认输入法候选词。");
    await observe(ctx.settleMs);
    await recheckField();
    if (showsSearchResults(obs, cls, platform, searchText, city)) return verified();
    if (!matchesInput() || hasPinyinCandidateBar(obs.blocks) || (layout && bossSearchLayout(obs.blocks)?.candidate)
      || !(await editorVerified())) {
      return failure("search_ime_unverified", "仍有输入法候选词或搜索内容发生变化，已暂停提交。");
    }
  }

  const target = cls.submitSearchTarget;
  if (layout && !target) return failure("search_ime_unverified", "输入法遮挡了搜索按钮，已暂停提交。");
  const submitted = target
    ? await ctx.driver.tap({ x: target.center[0], y: target.center[1], deviceType, serial })
    : await ctx.driver.key({ key: "enter", deviceType, serial });
  trace.push(ctx.makeTrace("searching", "submit_search", "已核对输入内容，正在确认搜索结果", submitted.ok));
  if (!submitted.ok) return failure(submitted.error ?? "search_submit_failed", "无法提交职位搜索。");

  for (let poll = 0; poll < 3; poll++) {
    await observe(poll === 0 ? ctx.searchSettleMs : ctx.settleMs);
    if (showsSearchResults(obs, cls, platform, searchText, city)) return verified();
    if (!obs.ok || obs.humanGate || cls.humanGate || cls.detectedPlatform !== platform) break;
  }
  return failure("search_not_verified", "未确认已进入目标职位的搜索结果，请检查手机上的搜索页后再继续。");
}

export function createPhoneNavigator(deps: PhoneNavigatorDeps): PhoneNavigator {
  const ctx = createNavigatorContext({
    ...deps, driver: guardDiscoveryAdapter(deps.driver),
    ...(deps.visionAdvisor ? { visionAdvisor: guardDiscoveryAdapter(deps.visionAdvisor) } : {}),
  });
  const discoverApps: PhoneNavigator["discoverApps"] = (options) => runDiscoverApps(ctx, options);
  const launchApp: PhoneNavigator["launchApp"] = (options) => runLaunchApp(ctx, options);
  const searchJobs: PhoneNavigator["searchJobs"] = (options) => runSearchJobs(ctx, launchApp, options);
  return {
    discoverApps,
    launchApp,
    searchJobs,
  };
}
