import { PHONE_APP_CATALOG } from "./app-catalog.js";
import {
  bossResultsQuery,
  bossSearchLayout,
  job51ResultsHeader,
  clamp,
  cleanText,
  CONTINUITY_RECONNECT_BTN_RE,
  hasBottomRecruitmentTabBar,
  hasMessageComposer,
  hasRecruitmentDetailChrome,
  HOME_LIBRARY_RE,
  IOS_HOME_WIDGET_OR_APP_RE,
  IOS_JIGGLE_DONE_RE,
  IOS_JIGGLE_EDIT_RE,
  PINYIN_CANDIDATE_BAR_RE,
  roundCoord,
  SALARY_CUE_RE,
  SEARCH_INPUT_CUE_RE,
  snapToHomeGridCol,
  SPOTLIGHT_BOTTOM_BAR_HINT_RE,
  SPOTLIGHT_DOWNLOAD_BTN_RE,
  SPOTLIGHT_NO_RESULTS_RE,
  SPOTLIGHT_SECTION_RE,
  SPOTLIGHT_STORE_SECTION_RE,
  STATUS_BAR_NOISE_RE,
  type PhoneNavigatorContext,
  type VisibleHomeAppIcon,
} from "./navigator-types.js";
import { detectHumanGateFromBlocks, pausedMirrorButton } from "./platform-parsers.js";
import {
  PHONE_PLATFORMS,
  type PhoneActionTraceEntry,
  type PhoneCollectPhase,
  type PhoneDeviceType,
  type PhoneObserveResult,
  type PhoneOcrBlock,
  type PhonePlatform,
} from "./types.js";

export function detectVisibleHomeAppIcons(blocks: readonly PhoneOcrBlock[]): VisibleHomeAppIcon[] {
  const found: VisibleHomeAppIcon[] = [];
  const seen = new Set<PhonePlatform>();

  // Pass 1: Direct single-block caption or in-icon text (width <= 0.36, length <= 28)
  for (const block of blocks) {
    const text = cleanText(block.text);
    const width = block.bbox[2] - block.bbox[0];
    if (!text || text.length > 28 || width > 0.36) continue;
    if (block.center[1] < 0.07 || block.center[1] > 0.96) continue;
    // The title of the mirrored app can sit between the clock and battery.
    // A transient search overlay must never turn that title into a launcher.
    if (block.center[1] < 0.11 && Math.abs(block.center[0] - 0.5) < 0.09 &&
        /^boss\s*直聘$/iu.test(text)) continue;

    for (const platform of PHONE_PLATFORMS) {
      if (seen.has(platform)) continue;
      const entry = PHONE_APP_CATALOG[platform];
      if (entry.iconRegex.test(text)) {
        // Icon artwork in the next row may sit as close as a caption. An
        // adjacent app with the same name printed above its own caption
        // identifies the label baseline without relying on a fixed grid.
        const alignedWithCaption = text === entry.platformName && blocks.some(label =>
          Math.abs(label.center[0] - block.center[0]) > .15 && Math.abs(label.center[1] - block.center[1]) < .01 &&
          PHONE_PLATFORMS.some(other => other !== platform && cleanText(label.text) === PHONE_APP_CATALOG[other].platformName) &&
          blocks.some(art => Math.abs(art.center[0] - label.center[0]) < .035 &&
            label.center[1] - art.center[1] > .028 && label.center[1] - art.center[1] < .082 &&
            cleanText(art.text) === cleanText(label.text)));
        const hasCaptionBelow = !alignedWithCaption && blocks.some(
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

  // Pass 2: Vertically/horizontally split in-icon stacked tokens (e.g. "BOSS" + "直聘")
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
            iconCenter: [roundCoord(clamp(avgX, 0.06, 0.94)), roundCoord(clamp(avgY, 0.06, 0.92))],
          });
        }
      }
    }
  }

  // Pass 3: Wallpaper-merged multi-column caption line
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

export function looksLikeHomeScreen(blocks: readonly PhoneOcrBlock[]): boolean {
  if (!blocks.length) return false;
  if (hasBottomRecruitmentTabBar(blocks) || hasRecruitmentDetailChrome(blocks) ||
      bossSearchLayout(blocks) || bossResultsQuery(blocks)) return false;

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

  if (blocks.some((b) => HOME_LIBRARY_RE.test(cleanText(b.text)))) {
    return true;
  }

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

  if (!hasSpotlightOverlayCues) {
    const iconCandidates = blocks.filter((b) => {
      const t = cleanText(b.text);
      if (!t || t.length > 16) return false;
      if (b.center[1] < 0.08 || b.center[1] > 0.88) return false;
      if (STATUS_BAR_NOISE_RE.test(t)) return false;
      if (SALARY_CUE_RE.test(t)) return false;
      return true;
    });
    // A list of small filter chips without a recognizable salary can look
    // like a grid. Keep the explicit home controls above authoritative.
    if (iconCandidates.length >= 6 && !hasZhaopinResultFilters(blocks) && !job51ResultsHeader(blocks)) {
      const columns = new Set(iconCandidates.map((b) => Math.min(3, Math.floor(b.center[0] * 4))));
      if (columns.size >= 3) {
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
    (b) => b.center[1] < 0.14 && b.center[0] < 0.35 && IOS_JIGGLE_EDIT_RE.test(cleanText(b.text)),
  );
  if (!hasTopLeftEdit) return false;
  return blocks.some(
    (b) => b.center[1] < 0.14 && b.center[0] > 0.65 && IOS_JIGGLE_DONE_RE.test(cleanText(b.text)),
  );
}

function hasZhaopinResultFilters(blocks: readonly PhoneOcrBlock[]): boolean {
  // iOS can merge the adjacent tabs and filters into single OCR blocks.
  const jobs = blocks.find(b => b.center[0] < .4 && b.center[1] > .14 && b.center[1] < .22 &&
    /^职位(?:\s*公司|$)/u.test(cleanText(b.text)));
  if (!jobs) return false;
  const row = (y: number, maxX: number) => blocks.filter(b => b.center[0] < maxX && Math.abs(b.center[1] - y) < .012)
    .sort((a, b) => a.center[0] - b.center[0]).map(b => cleanText(b.text)).join("").replace(/\s/gu, "");
  if (!/^职位公司(?:问小智|$)/u.test(row(jobs.center[1], .55))) return false;
  const filterY = jobs.center[1] + .042;
  return /^(?:全部)?最新附近$/u.test(row(filterY, .5)) &&
    blocks.some(b => Math.abs(b.center[1] - filterY) < .012 && b.center[0] > .6 && b.text.includes("筛选"));
}

export function isSpotlightOpen(blocks: readonly PhoneOcrBlock[]): boolean {
  if (!blocks.length || hasMessageComposer(blocks)) return false;
  if (hasBottomRecruitmentTabBar(blocks) || hasRecruitmentDetailChrome(blocks) ||
      bossSearchLayout(blocks) || bossResultsQuery(blocks)) return false;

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

  const hasInAppSearchCue = blocks.some((b) => {
    const text = cleanText(b.text);
    return SEARCH_INPUT_CUE_RE.test(text) || text === "聊天" ||
      (b.center[1] < 0.07 && PHONE_PLATFORMS.some(p => PHONE_APP_CATALOG[p].inAppBrandRegex.test(text)));
  });
  if (hasInAppSearchCue || looksLikeHomeScreen(blocks)) {
    return false;
  }

  const hasSpotlightCancel = blocks.some(
    (b) => /^(?:取消|cancel)$/iu.test(cleanText(b.text)) && (b.center[1] < 0.25 || b.center[1] > 0.78),
  );
  if (hasSpotlightCancel && blocks.some(b =>
    b.center[1] < 0.2 && b.center[0] < 0.72 && /^(?:搜索|search)$/iu.test(cleanText(b.text)))) {
    return true;
  }

  // Experience labels can look like numbered IME candidates. A verified
  // list only rules out that weak signal, never explicit Spotlight controls.
  const jobFilters = job51ResultsHeader(blocks) || hasZhaopinResultFilters(blocks);
  const hasIos26SpotlightBottomCue = blocks.some((b) => {
    if (b.center[1] < 0.84) return false;
    const t = cleanText(b.text);
    return (
      (b.center[0] < 0.72 && /^(?:搜索(?:\s*iPhone)?|search(?:\s*iPhone)?|Q)$/iu.test(t)) ||
      SPOTLIGHT_BOTTOM_BAR_HINT_RE.test(t) ||
      (!jobFilters && PINYIN_CANDIDATE_BAR_RE.test(t))
    );
  });
  if (hasIos26SpotlightBottomCue) {
    return true;
  }

  return false;
}

export async function tryReconnectContinuityIfEnded(
  ctx: PhoneNavigatorContext,
  obs: PhoneObserveResult,
  platform: PhonePlatform | undefined,
  deviceType: PhoneDeviceType,
  serial: string | undefined,
  trace: PhoneActionTraceEntry[],
): Promise<PhoneObserveResult> {
  if (deviceType !== "ios-continuity" || !obs.ok) return obs;
  const gate = detectHumanGateFromBlocks(obs.blocks);
  if (!gate || gate.reason !== "device_locked") return obs;

  const resume = pausedMirrorButton(obs.blocks);
  const reconnectBtn = resume ?? obs.blocks.find(
    (b) => b.center[1] >= 0.5 && b.center[1] <= 0.88 && CONTINUITY_RECONNECT_BTN_RE.test(cleanText(b.text)),
  );
  if (!reconnectBtn) return obs;

  const tapRes = resume && ctx.driver.resumePausedMirror
    ? await ctx.driver.resumePausedMirror()
    : await ctx.driver.tap({
        x: roundCoord(reconnectBtn.center[0]),
        y: roundCoord(reconnectBtn.center[1]),
        deviceType,
        serial,
      });
  trace.push(
    ctx.makeTrace(
      "launching_app",
      "auto_reconnect_mirror",
      resume ? "镜像连接已暂停，正在尝试继续" : "镜像连接已断开，正在尝试重新连接",
      tapRes.ok,
    ),
  );
  if (!tapRes.ok) return obs;
  if (ctx.reconnectSettleMs > 0) await ctx.sleep(ctx.reconnectSettleMs);

  const reObs = await ctx.driver.observe({
    ...(platform ? { platform } : {}),
    deviceType,
    serial,
  });
  return reObs.ok ? reObs : obs;
}

function findJiggleDoneButton(blocks: readonly PhoneOcrBlock[]): PhoneOcrBlock | undefined {
  return blocks.find(
    (b) => b.center[1] < 0.14 && b.center[0] > 0.65 && IOS_JIGGLE_DONE_RE.test(cleanText(b.text)),
  );
}

export async function exitJiggleModeIfNeeded(
  ctx: PhoneNavigatorContext,
  obs: PhoneObserveResult,
  deviceType: PhoneDeviceType,
  serial: string | undefined,
  trace: PhoneActionTraceEntry[],
  phase: PhoneCollectPhase,
  platform?: PhonePlatform,
  inPlaceOnly = false,
): Promise<PhoneObserveResult> {
  if (deviceType !== "ios-continuity" || !obs.ok || !isIosHomeJiggleMode(obs.blocks)) {
    return obs;
  }

  const doneBtn = findJiggleDoneButton(obs.blocks);
  if (inPlaceOnly && doneBtn) {
    const doneTap = await ctx.driver.tap({
      x: roundCoord(doneBtn.center[0]),
      y: roundCoord(doneBtn.center[1]),
      deviceType,
      serial,
    });
    if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 260));
    trace.push(
      ctx.makeTrace(phase, "exit_jiggle_mode", "检测到 iOS 主屏幕编辑抖动模式，已点击右上角「完成」原位退出", doneTap.ok),
    );
    const afterDone = await ctx.driver.observe({
      ...(platform ? { platform } : {}),
      deviceType,
      serial,
    });
    if (afterDone.ok && !isIosHomeJiggleMode(afterDone.blocks)) {
      return afterDone;
    }
    obs = afterDone.ok ? afterDone : obs;
  }

  const keyRes = await ctx.driver.key({ key: "home", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));
  trace.push(ctx.makeTrace(phase, "exit_jiggle_mode", "检测到 iOS 主屏幕编辑抖动模式，已按 Home 键退出", keyRes.ok));
  let reObs = await ctx.driver.observe({
    ...(platform ? { platform } : {}),
    deviceType,
    serial,
  });
  if (!reObs.ok) return obs;

  if (isIosHomeJiggleMode(reObs.blocks)) {
    const retryDone = findJiggleDoneButton(reObs.blocks);
    if (retryDone) {
      const tapDone = await ctx.driver.tap({
        x: roundCoord(retryDone.center[0]),
        y: roundCoord(retryDone.center[1]),
        deviceType,
        serial,
      });
      if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 260));
      trace.push(
        ctx.makeTrace(
          phase,
          "exit_jiggle_mode_done",
          "Home 键后仍处抖动模式，补点右上角「完成」确保退出编辑态",
          tapDone.ok,
        ),
      );
      const finalObs = await ctx.driver.observe({
        ...(platform ? { platform } : {}),
        deviceType,
        serial,
      });
      if (finalObs.ok) reObs = finalObs;
    }
  }

  return reObs;
}
