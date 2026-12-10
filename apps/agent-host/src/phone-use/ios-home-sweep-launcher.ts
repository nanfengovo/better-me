import { PHONE_APP_CATALOG } from "./app-catalog.js";
import {
  detectVisibleHomeAppIcons,
  exitJiggleModeIfNeeded,
  isIosHomeJiggleMode,
} from "./ios-surface-guards.js";
import {
  cleanText,
  extractHomePageSignature,
  hasRecruitmentDetailChrome,
  HOME_LIBRARY_RE,
  isSameHomePagePerceptually,
  MAX_HOME_SWEEP_PAGES,
  MAX_SWEEP_BUDGET_MS,
  MAX_SWEEP_VLM_CALLS,
  type PhoneNavigatorContext,
} from "./navigator-types.js";
import { detectHumanGateFromBlocks } from "./platform-parsers.js";
import { classifyScreenState } from "./screen-classifier.js";
import type {
  PhoneActionTraceEntry,
  PhoneAppLaunchResult,
  PhoneDeviceType,
  PhoneDiscoveredApp,
  PhoneObserveResult,
  PhonePlatform,
  PhoneScreenState,
  PhoneVisionModelSettings,
} from "./types.js";

export interface ForegroundVerifier {
  (
    platform: PhonePlatform,
    deviceType: PhoneDeviceType,
    serial: string | undefined,
    trace: PhoneActionTraceEntry[],
    existingApps: readonly PhoneDiscoveredApp[] | undefined,
    initialObs?: PhoneObserveResult,
  ): Promise<PhoneAppLaunchResult>;
}

export async function sweepIosHomeForAppLaunch(
  ctx: PhoneNavigatorContext,
  params: {
    platform: PhonePlatform;
    deviceType: PhoneDeviceType;
    serial: string | undefined;
    visionModel: PhoneVisionModelSettings | undefined;
    trace: PhoneActionTraceEntry[];
    discoveredApps: readonly PhoneDiscoveredApp[] | undefined;
    initialLastState: PhoneScreenState;
    verifyForeground: ForegroundVerifier;
  },
): Promise<PhoneAppLaunchResult> {
  const { platform, deviceType, serial, visionModel, trace, discoveredApps, verifyForeground } = params;
  const catalog = PHONE_APP_CATALOG[platform];
  let lastState = params.initialLastState;

  await ctx.driver.key({ key: "home", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));
  await ctx.driver.key({ key: "home", deviceType, serial });
  if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));

  let prevSweepSha = "";
  let prevSweepSig: Set<string> = new Set();
  let launchVlmCallsUsed = 0;
  const launchSweepStartMs = ctx.now().getTime();

  for (let page = 0; page < MAX_HOME_SWEEP_PAGES; page += 1) {
    if (page > 0 && ctx.now().getTime() - launchSweepStartMs > MAX_SWEEP_BUDGET_MS) {
      trace.push(
        ctx.makeTrace(
          "launching_app",
          "sweep_budget_reached",
          `桌面查找已达时间预算上限（第 ${page} 页），提前结束以防请求超时`,
          false,
        ),
      );
      break;
    }
    let pageObs = await ctx.driver.observe({ deviceType, serial });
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
    pageObs = await exitJiggleModeIfNeeded(ctx, pageObs, deviceType, serial, trace, "launching_app", platform, page > 0);
    if (isIosHomeJiggleMode(pageObs.blocks)) {
      trace.push(
        ctx.makeTrace(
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
    if (hasRecruitmentDetailChrome(pageObs.blocks)) {
      return verifyForeground(platform, deviceType, serial, trace, discoveredApps, pageObs);
    }
    let foundIcon: { matchedLabel: string; iconCenter: [number, number]; viaVlm?: boolean } | undefined =
      pageCls.visibleAppIcons.find((i) => i.platform === platform);

    // Multimodal VLM Home Screen + Folder icon locator (strictly bounded to MAX_SWEEP_VLM_CALLS including folder calls!)
    if (
      !foundIcon &&
      launchVlmCallsUsed < MAX_SWEEP_VLM_CALLS &&
      ctx.visionAdvisor &&
      pageObs.imagePath &&
      pageCls.state === "home_screen"
    ) {
      launchVlmCallsUsed += 1;
      const vlmRes = await ctx.visionAdvisor.locateAppsOnScreen({
        imagePath: pageObs.imagePath,
        blocks: pageObs.blocks,
        targetPlatforms: [platform],
        context: "home_screen",
        settings: visionModel,
      });
      if (vlmRes.jiggleMode) {
        trace.push(
          ctx.makeTrace(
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
        const folderTap = await ctx.driver.tap({
          x: vlmRes.openFolderCenter[0],
          y: vlmRes.openFolderCenter[1],
          deviceType,
          serial,
        });
        trace.push(
          ctx.makeTrace(
            "launching_app",
            "open_home_folder",
            `视觉模型在第 ${page + 1} 页发现疑似招聘文件夹，点开查找 ${catalog.platformName}`,
            folderTap.ok,
          ),
        );
        if (folderTap.ok) {
          if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));
          const folderObs = await ctx.driver.observe({ deviceType, serial });
          if (folderObs.ok && !isIosHomeJiggleMode(folderObs.blocks)) {
            const folderIcons = detectVisibleHomeAppIcons(folderObs.blocks);
            const folderHit = folderIcons.find((i) => i.platform === platform);
            if (folderHit) {
              foundIcon = folderHit;
            } else if (folderObs.imagePath && launchVlmCallsUsed < MAX_SWEEP_VLM_CALLS) {
              launchVlmCallsUsed += 1;
              const innerVlm = await ctx.visionAdvisor.locateAppsOnScreen({
                imagePath: folderObs.imagePath,
                blocks: folderObs.blocks,
                targetPlatforms: [platform],
                context: "home_screen",
                settings: visionModel,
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
              await ctx.driver.key({ key: "home", deviceType, serial });
              if (ctx.settleMs > 0) await ctx.sleep(Math.min(ctx.settleMs, 240));
            }
          }
        }
      }
    }

    if (foundIcon) {
      const tapRes = await ctx.driver.tap({
        x: foundIcon.iconCenter[0],
        y: foundIcon.iconCenter[1],
        deviceType,
        serial,
      });
      trace.push(
        ctx.makeTrace(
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
      return verifyForeground(platform, deviceType, serial, trace, discoveredApps);
    }

    const reachedLibrary = pageObs.blocks.some((b) => HOME_LIBRARY_RE.test(cleanText(b.text)));
    if (reachedLibrary) {
      break;
    }
    prevSweepSha = pageObs.sha256;
    prevSweepSig = extractHomePageSignature(pageObs.blocks);
    if (page < MAX_HOME_SWEEP_PAGES - 1) {
      await ctx.driver.swipe({
        from: [0.84, 0.812],
        to: [0.16, 0.812],
        durationMs: 160,
        deviceType,
        serial,
      });
      if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
    }
  }

  trace.push(
    ctx.makeTrace(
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
}
