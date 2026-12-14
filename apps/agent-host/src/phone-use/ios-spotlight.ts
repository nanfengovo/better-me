import { PHONE_APP_CATALOG } from "./app-catalog.js";
import { exitJiggleModeIfNeeded, isSpotlightOpen } from "./ios-surface-guards.js";
import {
  cleanText,
  hasPinyinCandidateBar,
  roundCoord,
  SPOTLIGHT_APP_SECTION_RE,
  SPOTLIGHT_BOTTOM_BAR_HINT_RE,
  SPOTLIGHT_DOWNLOAD_BTN_RE,
  SPOTLIGHT_NO_RESULTS_RE,
  SPOTLIGHT_NON_APP_SECTION_RE,
  SPOTLIGHT_OPEN_BTN_RE,
  SPOTLIGHT_STORE_SECTION_RE,
  SPOTLIGHT_SUGGESTION_SECTION_RE,
  type IosSpotlightDiscoveryParse,
  type PhoneNavigatorContext,
} from "./navigator-types.js";
import { detectHumanGateFromBlocks } from "./platform-parsers.js";
import { classifyScreenState } from "./screen-classifier.js";
import type {
  PhoneActionTraceEntry,
  PhoneCollectPhase,
  PhoneDeviceType,
  PhoneHumanGate,
  PhoneObserveResult,
  PhoneOcrBlock,
  PhonePlatform,
  PhoneVisionModelSettings,
} from "./types.js";

export function parseIosSpotlightDiscovery(
  platform: PhonePlatform,
  blocks: readonly PhoneOcrBlock[],
): IosSpotlightDiscoveryParse {
  if (!isSpotlightOpen(blocks)) {
    return { installState: "unknown" };
  }

  const catalog = PHONE_APP_CATALOG[platform];

  let storeOnlySectionY = Number.POSITIVE_INFINITY;
  let suggestionSectionY = Number.POSITIVE_INFINITY;
  let appListSectionY = Number.POSITIVE_INFINITY;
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

  const cancelRows = blocks
    .filter((b) => /^(?:取消|cancel)$/iu.test(cleanText(b.text)))
    .map((b) => b.center[1]);

  const downloadRows = blocks
    .filter((b) => SPOTLIGHT_DOWNLOAD_BTN_RE.test(cleanText(b.text)))
    .map((b) => b.center[1]);

  const openBtnBlocks = blocks.filter(
    (b) => b.center[1] >= 0.13 && b.center[1] <= 0.74 && SPOTLIGHT_OPEN_BTN_RE.test(cleanText(b.text)),
  );

  const sortedCandidates = blocks
    .filter((b) => b.center[1] >= 0.13 && b.center[1] <= 0.74)
    .sort((a, b) => a.center[1] - b.center[1] || a.center[0] - b.center[0]);

  // Pass 1: High-confidence match paired with an explicit "打开" / "OPEN" button on the same row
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

  // Pass 2: Installed Top Hit OR inside explicit '应用程序/Applications' section
  for (const block of sortedCandidates) {
    const t = cleanText(block.text);
    if (!t || !catalog.iconRegex.test(t)) continue;
    if (cancelRows.some((cy) => Math.abs(cy - block.center[1]) < 0.032)) continue;
    const insideExplicitAppsSection =
      appListSectionY < Number.POSITIVE_INFINITY &&
      block.center[1] > appListSectionY &&
      block.center[1] < storeOnlySectionY &&
      block.center[1] < nonAppSectionY;
    if (!insideExplicitAppsSection && block.center[1] >= sectionCutoffY) continue;
    if (downloadRows.some((dy) => Math.abs(dy - block.center[1]) < 0.045)) continue;

    return {
      installState: "installed",
      authoritative: true,
      matchedLabel: t,
      tapCenter: [roundCoord(block.center[0]), roundCoord(block.center[1])],
    };
  }

  // Pass 3: iOS 26 bottom Spotlight action bar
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

export async function closeIosSpotlight(
  ctx: PhoneNavigatorContext,
  deviceType: PhoneDeviceType,
  serial: string | undefined,
): Promise<void> {
  await ctx.driver.key({ key: "home", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(Math.min(ctx.settleMs, 150));
}

export async function openVerifiedIosSpotlight(
  ctx: PhoneNavigatorContext,
  deviceType: PhoneDeviceType,
  serial: string | undefined,
  trace: PhoneActionTraceEntry[],
  phase: PhoneCollectPhase,
  currentObs?: PhoneObserveResult,
): Promise<{
  opened: boolean;
  obs?: PhoneObserveResult;
  humanGate: PhoneHumanGate | null;
}> {
  let preObs = currentObs ?? (await ctx.driver.observe({ deviceType, serial }));
  if (preObs.ok) {
    const preGate = detectHumanGateFromBlocks(preObs.blocks);
    if (preGate && preGate.reason === "device_locked") {
      return { opened: false, obs: preObs, humanGate: preGate };
    }
    if (isSpotlightOpen(preObs.blocks)) {
      trace.push(ctx.makeTrace(phase, "open_spotlight", "iOS Spotlight 已处于打开状态，跳过重复触发", true));
      return { opened: true, obs: preObs, humanGate: null };
    }
    preObs = await exitJiggleModeIfNeeded(ctx, preObs, deviceType, serial, trace, phase);
    const preCls = classifyScreenState(preObs.blocks);
    if (preCls.state !== "spotlight_search" && preCls.state !== "home_screen") {
      await ctx.driver.key({ key: "home", deviceType, serial });
      trace.push(
        ctx.makeTrace(
          phase,
          "return_home_before_spotlight",
          `当前处于 ${preCls.state}，先按 Home 返回主屏幕再打开 Spotlight`,
          true,
        ),
      );
      if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 380));
      const homeObs = await ctx.driver.observe({ deviceType, serial });
      if (homeObs.ok) {
        const homeGate = detectHumanGateFromBlocks(homeObs.blocks);
        if (homeGate && homeGate.reason === "device_locked") {
          return { opened: false, obs: homeObs, humanGate: homeGate };
        }
        preObs = await exitJiggleModeIfNeeded(ctx, homeObs, deviceType, serial, trace, phase);
        if (isSpotlightOpen(preObs.blocks)) {
          trace.push(ctx.makeTrace(phase, "open_spotlight", "返回主屏幕后 iOS Spotlight 已打开", true));
          return { opened: true, obs: preObs, humanGate: null };
        }
      }
    }
  }

  // Attempt 1: Native Spotlight key shortcut (Cmd+3)
  const spKey = await ctx.driver.key({ key: "spotlight", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
  if (spKey.ok) {
    // The keyboard shortcut toggles Spotlight. Observe the transition before retrying.
    for (let poll = 0; poll < 2; poll++) {
      if (poll && ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
      const obs1 = await ctx.driver.observe({ deviceType, serial });
      if (!obs1.ok) continue;
      const gate1 = obs1.humanGate ?? detectHumanGateFromBlocks(obs1.blocks);
      if (gate1) return { opened: false, obs: obs1, humanGate: gate1 };
      if (isSpotlightOpen(obs1.blocks)) {
        trace.push(ctx.makeTrace(phase, "open_spotlight", "已通过快捷键打开并验证 iOS Spotlight", true));
        return { opened: true, obs: obs1, humanGate: null };
      }
    }
  }

  // When the shortcut has no effect, prefer the visible Home-screen Search pill.
  await ctx.driver.key({ key: "home", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 380));
  const home = await ctx.driver.observe({ deviceType, serial });
  const gate = home.humanGate ?? detectHumanGateFromBlocks(home.blocks);
  if (!home.ok || gate) return { opened: false, obs: home, humanGate: gate };
  const surface = classifyScreenState(home.blocks);
  if (surface.state === "spotlight_search") return { opened: true, obs: home, humanGate: null };
  if (surface.state !== "home_screen") return { opened: false, obs: home, humanGate: null };
  const searchPill = home.blocks.find(({ text, center: [x, y] }) =>
    /^(?:搜索|search)$/iu.test(cleanText(text)) && x >= 0.35 && x <= 0.65 && y >= 0.76 && y <= 0.88);
  if (searchPill) {
    await ctx.driver.tap({ x: searchPill.center[0], y: searchPill.center[1], deviceType, serial });
  } else {
    await ctx.driver.key({ key: "spotlight", deviceType, serial });
  }
  if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
  const obs2 = await ctx.driver.observe({ deviceType, serial });
  if (!obs2.ok) {
    trace.push(ctx.makeTrace(phase, "open_spotlight", "未能打开 iOS Spotlight（重试快捷键观测失败）", false));
    return { opened: false, humanGate: null };
  }
  const gate2 = detectHumanGateFromBlocks(obs2.blocks);
  if (gate2 && gate2.reason === "device_locked") {
    return { opened: false, obs: obs2, humanGate: gate2 };
  }
  const opened = isSpotlightOpen(obs2.blocks);
  trace.push(
    ctx.makeTrace(
      phase,
      "open_spotlight",
      opened
        ? "已返回主屏幕并验证 iOS Spotlight 已打开"
        : "未能验证 iOS Spotlight 已打开，将改用桌面视觉扫描",
      opened,
    ),
  );
  return { opened, obs: obs2, humanGate: null };
}

export async function probePlatformInSpotlight(
  ctx: PhoneNavigatorContext,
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
}> {
  const entry = PHONE_APP_CATALOG[platform];
  const verifySpotlight = async () => {
    const obs = await ctx.driver.observe({ deviceType, serial });
    const gate = obs.humanGate ?? detectHumanGateFromBlocks(obs.blocks);
    if (gate || !obs.ok || !isSpotlightOpen(obs.blocks)) {
      return { ok: false, obs, parsed: { installState: "unknown" as const }, humanGate: gate };
    }
    return null;
  };
  const beforeClear = await verifySpotlight();
  if (beforeClear) return beforeClear;
  const cleared = await ctx.driver.key({ key: "clear", deviceType, serial });
  if (!cleared.ok) return { ok: false, parsed: { installState: "unknown" }, humanGate: null };
  const beforeType = await verifySpotlight();
  if (beforeType) return beforeType;
  const typed = await ctx.driver.type({
    text: entry.asciiSpotlightQuery,
    submit: false,
    mode: "unicode",
    deviceType,
    serial,
  });
  if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);

  if (!typed.ok) return { ok: false, parsed: { installState: "unknown" }, humanGate: null };
  let spObs = await ctx.driver.observe({ deviceType, serial });
  if (!spObs.ok) {
    return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: null };
  }

  const gate1 = detectHumanGateFromBlocks(spObs.blocks);
  if (gate1 && (!onlyDeviceLockedGate || gate1.reason === "device_locked")) {
    return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gate1 };
  }

  let parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
  let hadPinyinBar = false;

  if (parsed.installState !== "installed" && isSpotlightOpen(spObs.blocks) && hasPinyinCandidateBar(spObs.blocks)) {
    hadPinyinBar = true;
    await ctx.driver.key({ key: "enter", deviceType, serial });
    trace.push(
      ctx.makeTrace(phase, "commit_pinyin_buffer", `检测到拼音候选栏，提交检索词「${entry.asciiSpotlightQuery}」`, true),
    );
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    const committedObs = await ctx.driver.observe({ deviceType, serial });
    if (committedObs.ok) {
      spObs = committedObs;
      const gate2 = detectHumanGateFromBlocks(spObs.blocks);
      if (gate2 && (!onlyDeviceLockedGate || gate2.reason === "device_locked")) {
        return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gate2 };
      }
      parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
    }
  }

  const cjkQuery = entry.spotlightQueries.find((q) => /[\u4e00-\u9fa5]/u.test(q));
  if (
    parsed.installState !== "installed" &&
    !parsed.authoritative &&
    hadPinyinBar &&
    cjkQuery &&
    isSpotlightOpen(spObs.blocks)
  ) {
    const clearedAgain = await ctx.driver.key({ key: "clear", deviceType, serial });
    if (!clearedAgain.ok) return { ok: false, parsed: { installState: "unknown" }, humanGate: null };
    const beforeRetry = await verifySpotlight();
    if (beforeRetry) return beforeRetry;
    const retried = await ctx.driver.type({
      text: cjkQuery,
      submit: false,
      mode: "paste",
      deviceType,
      serial,
    });
    if (!retried.ok) return { ok: false, parsed: { installState: "unknown" }, humanGate: null };
    trace.push(
      ctx.makeTrace(phase, "spotlight_cjk_retry", `拼音英文词未命中本地 App，改用中文名称「${cjkQuery}」精确检索`, true),
    );
    if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));
    const cjkObs = await ctx.driver.observe({ deviceType, serial });
    if (cjkObs.ok) {
      spObs = cjkObs;
      const gateCjk = detectHumanGateFromBlocks(spObs.blocks);
      if (gateCjk && (!onlyDeviceLockedGate || gateCjk.reason === "device_locked")) {
        return { ok: false, obs: spObs, parsed: { installState: "unknown" }, humanGate: gateCjk };
      }
      parsed = parseIosSpotlightDiscovery(platform, spObs.blocks);
    }
  }

  if (
    parsed.installState !== "installed" &&
    !parsed.authoritative &&
    ctx.visionAdvisor &&
    spObs.imagePath &&
    spObs.blocks.length < 4 &&
    isSpotlightOpen(spObs.blocks)
  ) {
    const vlmRes = await ctx.visionAdvisor.locateAppsOnScreen({
      imagePath: spObs.imagePath,
      blocks: spObs.blocks,
      targetPlatforms: [platform],
      context: "spotlight",
      settings: visionSettings,
    });
    const vlmHit = vlmRes.icons.find((i) => i.platform === platform);
    if (vlmHit) {
      trace.push(
        ctx.makeTrace(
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
}
