import { PHONE_APP_CATALOG } from "./app-catalog.js";
import type { PhoneDriver } from "./driver.js";
import { detectVisibleHomeAppIcons, isSpotlightOpen, looksLikeHomeScreen } from "./ios-surface-guards.js";
import {
  BENIGN_DISMISS_BTN_RE,
  BENIGN_MODAL_CUE_RE,
  bossResultsQuery,
  bossSearchLayout,
  cleanText,
  hasMessageComposer,
  hasRecruitmentDetailChrome,
  JOB_DETAIL_BOTTOM_CTA_RE,
  JOB_DETAIL_HEADING_RE,
  roundCoord,
  SALARY_CUE_RE,
  SEARCH_INPUT_CUE_RE,
  SKIP_SPLASH_RE,
  STATUS_BAR_NOISE_RE,
  WRONG_TAB_FEED_CUE_RE,
  WRONG_TAB_MESSAGE_CUE_RE,
  WRONG_TAB_PROFILE_CUE_RE,
  type PhoneNavigatorContext,
  type ScreenStateClassification,
} from "./navigator-types.js";
import { detectHumanGateFromBlocks, isForbiddenWriteActionText } from "./platform-parsers.js";
import {
  PHONE_PLATFORMS,
  type PhoneActionTraceEntry,
  type PhoneAppLaunchOptions,
  type PhoneOcrBlock,
  type PhonePlatform,
  type PhoneScreenState,
} from "./types.js";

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

    if (!isHome) {
      if (topBlocks.some((b) => entry.inAppBrandRegex.test(cleanText(b.text)))) {
        score += 6;
      }
    }

    if (!isHome) {
      let chipHits = 0;
      for (const chip of entry.inAppFilterChips) {
        if (chipTexts.includes(chip.toLowerCase())) chipHits += 1;
      }
      if (chipHits >= 2 && (tabHits >= 1 || topBlocks.length > 0)) {
        score += 2;
      }
      if (
        platform === "linkedin" &&
        /\b(?:Easy\s+Apply|Actively\s+recruiting|My\s+Network|Top\s+job\s+picks)\b/i.test(fullJoined)
      ) {
        score += 6;
      }
      if (
        platform === "boss" &&
        /BOSS直聘/i.test(fullJoined) &&
        (tabHits >= 1 || /推荐|职位描述|立即沟通/.test(fullJoined))
      ) {
        score += 4;
      }
      if (
        platform === "51job" &&
        /前程无忧|51\s*job/i.test(fullJoined) &&
        (tabHits >= 1 || /职位信息|立即申请/.test(fullJoined))
      ) {
        score += 4;
      }
      if (
        platform === "liepin" &&
        /猎聘/i.test(fullJoined) &&
        (tabHits >= 1 || /猎头顾问|职责描述/.test(fullJoined))
      ) {
        score += 4;
      }
      if (
        platform === "zhaopin" &&
        /智联招聘/i.test(fullJoined) &&
        (tabHits >= 1 || /智联|立即投递/.test(fullJoined))
      ) {
        score += 4;
      }
    }

    const adjustedScore = score > 0 && targetPlatformHint === platform ? score + 0.5 : score;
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
  const hasDetailChrome = hasRecruitmentDetailChrome(blocks);
  const visibleAppIcons = hasDetailChrome ? [] : detectVisibleHomeAppIcons(blocks);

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
    detectedPlatform ?? (!isHome && targetPlatform && (parsedCardCount ?? 0) > 0 ? targetPlatform : null);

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
          center: [roundCoord(jobTabBlock.center[0]), roundCoord(jobTabBlock.center[1])] as [number, number],
        }
      : undefined;

    // A chat can also contain job cards, a keyboard and a search button.
    if (hasMessageComposer(blocks)) {
      return {
        state: "target_app_wrong_tab", detectedPlatform: effectivePlatform, humanGate: null,
        ...(jobTabTarget ? { jobTabTarget } : {}), visibleAppIcons,
      };
    }

    // 4a. Job Detail Page
    const hasDetailHeading = blocks.some((b) => JOB_DETAIL_HEADING_RE.test(cleanText(b.text)));
    const hasDetailBottomCta = blocks.some(
      (b) => b.center[1] >= 0.82 && JOB_DETAIL_BOTTOM_CTA_RE.test(cleanText(b.text)),
    );
    const salaryBlockCount = blocks.filter(
      (b) => b.center[1] >= 0.13 && b.center[1] <= 0.88 && SALARY_CUE_RE.test(cleanText(b.text)),
    ).length;
    if (hasDetailChrome || ((hasDetailHeading || hasDetailBottomCta) && (parsedCardCount ?? 0) <= 1 && salaryBlockCount <= 1)) {
      return {
        state: "target_app_job_detail",
        detectedPlatform: effectivePlatform,
        humanGate: null,
        ...(jobTabTarget ? { jobTabTarget } : {}),
        visibleAppIcons,
      };
    }

    // 4b. Search Input Screen
    const bossEditor = effectivePlatform === "boss" ? bossSearchLayout(blocks) : null;
    const hasSearchInputCue = blocks.some((b) => SEARCH_INPUT_CUE_RE.test(cleanText(b.text))) || Boolean(bossEditor);
    const topCancelBlock = blocks.find(
      (b) => b.center[1] < 0.18 && /^(?:取消|cancel)$/iu.test(cleanText(b.text)),
    );
    const topSubmitSearchBlock = blocks.find(
      (b) => b.center[1] < 0.22 && b.center[0] > 0.68 && /^(?:搜索|search)$/iu.test(cleanText(b.text)),
    );
    const keyboardSubmitSearchBlock = blocks.find(
      (b) => b.center[1] >= 0.84 && b.center[0] >= 0.68 && /^(?:搜索|search|前往|go)$/iu.test(cleanText(b.text)),
    );
    const effectiveSubmitBlock = topSubmitSearchBlock ?? keyboardSubmitSearchBlock;
    if (
      hasSearchInputCue ||
      ((topCancelBlock || topSubmitSearchBlock) &&
        (parsedCardCount ?? 0) === 0 &&
        salaryBlockCount === 0 &&
        !jobTabBlock)
    ) {
      const searchInputBox = bossEditor ? blocks.find(b =>
        b.center[0] > 0.13 && b.center[0] < 0.79 && Math.abs(b.center[1] - bossEditor.fieldY) < 0.018
      ) : blocks.find(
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
                center: [roundCoord(searchInputBox.center[0]), roundCoord(searchInputBox.center[1])] as [
                  number,
                  number,
                ],
              },
            }
          : {}),
        visibleAppIcons,
      };
    }

    // 4c. Wrong Tab
    const topFilterChips = blocks.filter(
      (b) =>
        b.center[1] >= 0.05 &&
        b.center[1] <= (effectivePlatform === "boss" ? 0.205 : 0.16) &&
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
      return catalog.searchPlaceholders.some((p) => t.includes(p.toLowerCase())) || t.includes("🔍");
    });

    // On Continuity the signal and battery icons can be merged with "5G"
    // by OCR. Only consider role labels below the BOSS window title.
    const bossTitle = effectivePlatform === "boss" && topFilterChips.length >= 2
      ? blocks.find(b => b.center[1] <= 0.1 && Math.abs(b.center[0] - 0.5) < 0.15 &&
        catalog.inAppBrandRegex.test(cleanText(b.text))) : undefined;
    const queryCandidate = (effectivePlatform === "boss" ? bossResultsQuery(blocks) : undefined) ?? blocks.find((b) => {
      if (b.center[1] < 0.05 || b.center[1] > 0.145) return false;
      if (bossTitle && b.center[1] < bossTitle.center[1] + 0.025) return false;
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

    // The full Continuity window includes a title bar. BOSS renders its
    // magnifier on the same row as the selected role, above the feed filters.
    const roleRow = effectivePlatform === "boss" && queryCandidate && topFilterChips.length >= 2 &&
      topFilterChips.some(chip => chip.center[1] > queryCandidate.center[1] + 0.02) &&
      blocks.some(b => b.center[1] < queryCandidate.center[1] && catalog.inAppBrandRegex.test(cleanText(b.text)))
      ? roundCoord(queryCandidate.center[1]) : catalog.fallbackSearchTap[1];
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
            center: [roundCoord(queryCandidate.center[0]), roundCoord(queryCandidate.center[1])] as [number, number],
          }
        : {
            text: "fallback-search",
            center: [catalog.fallbackSearchTap[0], roleRow] as [number, number],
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

export async function dismissBenignPopups(
  ctx: PhoneNavigatorContext,
  platform: PhonePlatform,
  deviceType: PhoneAppLaunchOptions["deviceType"],
  serial: string | undefined,
  trace: PhoneActionTraceEntry[],
  initialObs?: Awaited<ReturnType<PhoneDriver["observe"]>>,
  maxDismiss = 2,
) {
  let obs = initialObs ?? (await ctx.driver.observe({ platform, deviceType, serial }));
  let cls = obs.ok
    ? classifyScreenState(obs.blocks, platform, obs.cards.length)
    : {
        state: "unknown" as PhoneScreenState,
        detectedPlatform: null,
        humanGate: null,
        visibleAppIcons: [],
      };

  for (let i = 0; i < maxDismiss; i += 1) {
    if (!obs.ok || obs.humanGate || cls.state !== "benign_popup" || !cls.dismissTarget) break;
    const tapRes = await ctx.driver.tap({
      x: cls.dismissTarget.center[0],
      y: cls.dismissTarget.center[1],
      deviceType,
      serial,
    });
    trace.push(
      ctx.makeTrace("dismissing_popup", "dismiss_benign_popup", `自动关闭弹窗「${cls.dismissTarget.text}」`, tapRes.ok),
    );
    if (!tapRes.ok) break;
    if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    obs = await ctx.driver.observe({ platform, deviceType, serial });
    cls = obs.ok
      ? classifyScreenState(obs.blocks, platform, obs.cards.length)
      : {
          state: "unknown" as PhoneScreenState,
          detectedPlatform: null,
          humanGate: null,
          visibleAppIcons: [],
        };
  }

  return { obs, cls };
}
