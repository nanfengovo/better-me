import { PHONE_APP_CATALOG } from "./app-catalog.js";
import { runDiscoverApps } from "./app-discovery.js";
import { runLaunchApp } from "./app-launcher.js";
import {
  cleanText,
  createNavigatorContext,
  PINYIN_CANDIDATE_BAR_RE,
  roundCoord,
  SEARCH_INPUT_CUE_RE,
  STATUS_BAR_NOISE_RE,
  type PhoneNavigator,
  type PhoneNavigatorContext,
  type PhoneNavigatorDeps,
} from "./navigator-types.js";
import { isForbiddenWriteActionText } from "./platform-parsers.js";
import { classifyScreenState, dismissBenignPopups } from "./screen-classifier.js";
import type {
  PhoneActionTraceEntry,
  PhoneAppSearchOptions,
  PhoneAppSearchResult,
  PhoneHumanGate,
  PhoneOcrBlock,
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

  // Exit detail page if currently inside a single job detail
  if (cls.state === "target_app_job_detail") {
    await ctx.driver.key({ key: "back", deviceType, serial });
    trace.push(ctx.makeTrace("navigating_tab", "exit_detail", "从职位详情返回职位列表", true));
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));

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

    if (obs.ok && cls.state === "target_app_job_detail" && ctx.visionAdvisor && obs.imagePath) {
      const diag = await ctx.visionAdvisor.diagnoseStuckScreen({
        imagePath: obs.imagePath,
        blocks: obs.blocks,
        platform,
        goal: "exit_detail",
        settings: options.visionModel,
      });
      if (diag.action.kind === "tap") {
        await ctx.driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
        trace.push(
          ctx.makeTrace(
            "navigating_tab",
            "vlm_exit_detail",
            `视觉模型（${diag.modelName ?? "VLM"}）引导退出详情页：${diag.action.reason}`,
            true,
          ),
        );
        if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
        ({ obs, cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace));
      }
    }
  }

  // Switch to Jobs tab if currently on wrong tab
  if (cls.state === "target_app_wrong_tab") {
    const tabCenter = cls.jobTabTarget?.center ?? [0.12, 0.94];
    const tabName = cls.jobTabTarget?.text ?? catalog.jobTabs[0] ?? "职位";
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

  // Skip redundant re-entry if currentQueryText already matches keyword/searchText
  if (
    cls.state === "target_app_job_list" &&
    cls.currentQueryText &&
    cls.currentQueryText.toLowerCase() === searchText.toLowerCase()
  ) {
    trace.push(
      ctx.makeTrace("searching", "query_already_active", `当前已是「${cls.currentQueryText}」搜索结果，跳过重复输入`, true),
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
    const tapRes = await ctx.driver.tap({
      x: targetCenter[0],
      y: targetCenter[1],
      deviceType,
      serial,
    });
    trace.push(ctx.makeTrace("searching", "tap_search_bar", `点击搜索入口准备检索「${searchText}」`, tapRes.ok));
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
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
  }

  // Clear input and type keyword with submit
  const isPureAsciiQuery = /^[\x20-\x7E]+$/.test(searchText);
  await ctx.driver.key({ key: "clear", deviceType, serial });
  const typeRes = await ctx.driver.type({
    text: searchText,
    submit: true,
    ...(deviceType === "ios-continuity" && isPureAsciiQuery ? { mode: "unicode" as const } : {}),
    deviceType,
    serial,
  });
  trace.push(ctx.makeTrace("searching", "type_search_keyword", `已输入关键词「${searchText}」并提交搜索`, typeRes.ok));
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
  if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);

  // Observe post-search state; handle iOS Pinyin candidate bar commit + explicit submit button
  const preSearchObs = obs;
  let after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
  const postSearchReflection = evaluatePostActionReflection(
    preSearchObs,
    after.obs,
    { kind: "type_search_keyword", detail: searchText },
    { targetPlatform: platform, unchangedStreak: 0 },
  );
  if (postSearchReflection.needsHumanGate && postSearchReflection.humanGate) {
    return {
      ok: false,
      platform,
      keyword,
      ...(city ? { city } : {}),
      screenState: postSearchReflection.screenState,
      cards: [],
      humanGate: postSearchReflection.humanGate,
      trace,
      error: postSearchReflection.humanGate.reason,
    };
  }
  if (
    deviceType === "ios-continuity" &&
    after.obs.ok &&
    after.obs.blocks.some((b) => b.center[1] >= 0.8 && PINYIN_CANDIDATE_BAR_RE.test(cleanText(b.text)))
  ) {
    await ctx.driver.key({ key: "enter", deviceType, serial });
    trace.push(ctx.makeTrace("searching", "commit_pinyin_search", "检测到拼音候选栏，提交搜索词", true));
    if (ctx.searchSettleMs > 0) await ctx.sleep(Math.min(ctx.searchSettleMs, 400));
    after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
    if (after.obs.ok && after.cls.state === "target_app_search_input" && !after.cls.submitSearchTarget) {
      await ctx.driver.key({ key: "enter", deviceType, serial });
      if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
      after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
    }
  }
  if (after.obs.ok && after.cls.state === "target_app_search_input" && after.cls.submitSearchTarget) {
    const submitTap = await ctx.driver.tap({
      x: after.cls.submitSearchTarget.center[0],
      y: after.cls.submitSearchTarget.center[1],
      deviceType,
      serial,
    });
    trace.push(
      ctx.makeTrace("searching", "tap_submit_search", `点击「${after.cls.submitSearchTarget.text}」按钮确认搜索`, submitTap.ok),
    );
    if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
    after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
  }

  // Anti-stuck search recovery: autocomplete suggestion row or Multimodal VLM
  if (after.obs.ok && after.cls.state === "target_app_search_input") {
    const suggestionBlock = after.obs.blocks.find((b) => {
      if (b.center[1] < 0.14 || b.center[1] > 0.34) return false;
      const t = cleanText(b.text);
      if (!t || SEARCH_INPUT_CUE_RE.test(t) || STATUS_BAR_NOISE_RE.test(t)) return false;
      if (isForbiddenWriteActionText(t).blocked) return false;
      return (
        t.toLowerCase().includes(keyword.toLowerCase()) || (city ? t.toLowerCase().includes(city.toLowerCase()) : false)
      );
    });
    if (suggestionBlock) {
      const sugTap = await ctx.driver.tap({
        x: roundCoord(suggestionBlock.center[0]),
        y: roundCoord(suggestionBlock.center[1]),
        deviceType,
        serial,
      });
      trace.push(
        ctx.makeTrace(
          "searching",
          "tap_search_suggestion",
          `搜索页仍未跳转，点击联想词「${cleanText(suggestionBlock.text)}」进入列表`,
          sugTap.ok,
        ),
      );
      if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
      after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
    }
  }

  if (
    after.obs.ok &&
    after.cls.state !== "target_app_job_list" &&
    !after.cls.humanGate &&
    ctx.visionAdvisor &&
    after.obs.imagePath
  ) {
    const diag = await ctx.visionAdvisor.diagnoseStuckScreen({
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
      await ctx.driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
      trace.push(
        ctx.makeTrace(
          "searching",
          "vlm_unstuck_search",
          `视觉模型（${diag.modelName ?? "VLM"}）执行脱困动作：${diag.action.reason}`,
          true,
        ),
      );
      if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
      after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
    } else if (diag.action.kind === "enter") {
      await ctx.driver.key({ key: "enter", deviceType, serial });
      trace.push(
        ctx.makeTrace(
          "searching",
          "vlm_unstuck_enter",
          `视觉模型（${diag.modelName ?? "VLM"}）触发回车提交：${diag.action.reason}`,
          true,
        ),
      );
      if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
      after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
    } else if (diag.action.kind === "back") {
      await ctx.driver.key({ key: "back", deviceType, serial });
      trace.push(
        ctx.makeTrace(
          "searching",
          "vlm_unstuck_back",
          `视觉模型（${diag.modelName ?? "VLM"}）触发返回恢复：${diag.action.reason}`,
          true,
        ),
      );
      if (ctx.searchSettleMs > 0) await ctx.sleep(ctx.searchSettleMs);
      after = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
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

  const topLabels = new Set(after.obs.blocks.filter((block) => block.center[1] < 0.28).map((block) => cleanText(block.text)));
  const showsRequestedQuery = [...topLabels].some((label) => label.toLowerCase() === searchText.toLowerCase());
  const bossRecommendations = platform === "boss" && !showsRequestedQuery &&
    ["推荐", "附近", "最新"].every((label) => topLabels.has(label));
  const reachedList = after.cls.state === "target_app_job_list" && after.cls.detectedPlatform === platform && !bossRecommendations;
  if (!reachedList && !after.cls.humanGate) {
    trace.push(ctx.makeTrace("searching", "search_not_verified", "提交后未确认进入目标平台的职位列表", false));
  }
  return {
    ok: reachedList && !after.cls.humanGate,
    platform,
    keyword,
    ...(city ? { city } : {}),
    screenState: after.cls.state,
    cards: reachedList ? after.obs.cards : [],
    humanGate: after.cls.humanGate,
    trace,
    ...(after.cls.humanGate ? { error: after.cls.humanGate.reason } : reachedList ? {} : {
      error: "search_not_verified",
      message: "未确认已进入搜索结果，请检查手机上的搜索页后再继续。",
    }),
  };
}

export function createPhoneNavigator(deps: PhoneNavigatorDeps): PhoneNavigator {
  const ctx = createNavigatorContext(deps);
  const discoverApps: PhoneNavigator["discoverApps"] = (options) => runDiscoverApps(ctx, options);
  const launchApp: PhoneNavigator["launchApp"] = (options) => runLaunchApp(ctx, options);
  const searchJobs: PhoneNavigator["searchJobs"] = (options) => runSearchJobs(ctx, launchApp, options);
  return {
    discoverApps,
    launchApp,
    searchJobs,
  };
}
