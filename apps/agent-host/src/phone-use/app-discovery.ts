import { guardDiscoveryAdapter, phoneRequestScope } from "./discovery-operations.js";
import { findPlatformByAndroidPackage, PHONE_APP_CATALOG } from "./app-catalog.js";
import { closeIosSpotlight, openVerifiedIosSpotlight, probePlatformInSpotlight } from "./ios-spotlight.js";
import {
  exitJiggleModeIfNeeded,
  isIosHomeJiggleMode,
  tryReconnectContinuityIfEnded,
} from "./ios-surface-guards.js";
import {
  cleanText,
  extractHomePageSignature,
  HOME_LIBRARY_RE,
  isSameHomePagePerceptually,
  MAX_HOME_SWEEP_PAGES,
  MAX_SWEEP_BUDGET_MS,
  MAX_SWEEP_VLM_CALLS,
  type PhoneNavigatorContext,
} from "./navigator-types.js";
import { detectHumanGateFromBlocks } from "./platform-parsers.js";
import { classifyScreenState } from "./screen-classifier.js";
import {
  PHONE_PLATFORM_NAMES,
  PHONE_PLATFORMS,
  type PhoneActionTraceEntry,
  type PhoneAppDiscoveryOptions,
  type PhoneAppDiscoveryResult,
  type PhoneDiscoveredApp,
  type PhoneHumanGate,
  type PhonePlatform,
  type PhoneScreenState,
} from "./types.js";

export async function runDiscoverApps(
  ctx: PhoneNavigatorContext,
  options: PhoneAppDiscoveryOptions = {},
): Promise<PhoneAppDiscoveryResult> {
  if (phoneRequestScope.getStore()?.check) {
    ctx = { ...ctx, driver: guardDiscoveryAdapter(ctx.driver),
      ...(ctx.visionAdvisor ? { visionAdvisor: guardDiscoveryAdapter(ctx.visionAdvisor) } : {}) };
  }
  const startedMs = ctx.now().getTime();
  const strategy = options.strategy ?? "auto";
  const targetPlatforms =
    options.platforms && options.platforms.length > 0 ? [...new Set(options.platforms)] : [...PHONE_PLATFORMS];
  const trace: PhoneActionTraceEntry[] = [];

  const status = await (ctx.driver.getDiscoveryStatus?.() ?? ctx.driver.getStatus());
  const deviceType = options.deviceType ?? status.activeDeviceType;
  const serial = options.serial ?? (deviceType === "android-scrcpy"
    ? status.androidDevices.find(device => device.state === "device")?.serial
    : undefined);

  if (!deviceType) {
    trace.push(
      ctx.makeTrace(
        "error",
        "device_unavailable",
        "未检测到已运行的 iPhone 镜像窗口或 Android 设备（no_active_phone_device）",
        false,
      ),
    );
    return {
      ok: false,
      error: "no_active_phone_device",
      strategy,
      elapsedMs: Math.max(1, ctx.now().getTime() - startedMs),
      apps: [],
      activePlatform: null,
      screenState: "unknown",
      humanGate: null,
      trace,
    };
  }

  const checkedAt = ctx.now().toISOString();

  // ── Android: pm list packages + dumpsys foreground + screen state verification ──
  if (deviceType === "android-scrcpy") {
    const [pkgSet, fgPkg] = await Promise.all([
      ctx.driver.listAndroidPackages ? ctx.driver.listAndroidPackages(serial) : Promise.resolve(new Set<string>()),
      ctx.driver.getAndroidForegroundPackage ? ctx.driver.getAndroidForegroundPackage(serial) : Promise.resolve(null),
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
      ctx.makeTrace(
        "discovering",
        "adb_pm_discover",
        `Android 包管理器检测完成：已安装 ${installedCount}/${apps.length} 个招聘 App`,
        true,
      ),
    );
    ctx.driver.updateDiscoveryCache?.(apps, activePlatform, checkedAt, serial ?? deviceType);
    let verifiedScreenState: PhoneScreenState = activePlatform ? "unknown" : "other_app";
    let verifiedHumanGate: PhoneHumanGate | null = null;
    if (activePlatform) {
      const androidObs = await ctx.driver.observe({
        deviceType,
        serial,
        platform: activePlatform,
        fast: true,
      });
      if (androidObs.ok && androidObs.blocks.length > 0) {
        const cls = classifyScreenState(androidObs.blocks, activePlatform, androidObs.cards.length);
        verifiedScreenState = cls.state;
        verifiedHumanGate = androidObs.humanGate ?? cls.humanGate;
      }
    }
    return {
      ok: true,
      deviceType,
      strategy,
      elapsedMs: Math.max(1, ctx.now().getTime() - startedMs),
      apps,
      activePlatform,
      screenState: verifiedScreenState,
      humanGate: verifiedHumanGate,
      trace,
    };
  }

  // ── iOS: current-screen OCR + optional Spotlight / Home Screen scan ──
  let initialObs = await ctx.driver.observe({ deviceType, serial });
  if (!initialObs.ok) {
    const obsErr = initialObs.error?.trim() || "observe_failed";
    trace.push(
      ctx.makeTrace(
        "error",
        "observe_initial_screen",
        `首次识屏失败：${obsErr}`,
        false,
      ),
    );
    return {
      ok: false,
      error: obsErr,
      deviceType,
      strategy,
      elapsedMs: Math.max(1, ctx.now().getTime() - startedMs),
      apps: [],
      activePlatform: null,
      screenState: "unknown",
      humanGate: null,
      trace,
    };
  }

  initialObs = await tryReconnectContinuityIfEnded(ctx, initialObs, undefined, deviceType, serial, trace);
  initialObs = await exitJiggleModeIfNeeded(ctx, initialObs, deviceType, serial, trace, "discovering");

  const initialCls = classifyScreenState(initialObs.blocks);
  const cachedMap = new Map<PhonePlatform, PhoneDiscoveredApp>(
    (status.activeDeviceType === deviceType ? status.discoveredApps ?? [] : []).map((item) => [item.platform, item]),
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
      ctx.makeTrace(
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
      elapsedMs: Math.max(1, ctx.now().getTime() - startedMs),
      apps,
      activePlatform: initialCls.detectedPlatform,
      screenState: initialCls.state,
      humanGate: initialCls.humanGate,
      trace,
    };
  }

  trace.push(
    ctx.makeTrace(
      "discovering",
      "observe_initial_screen",
      `首屏状态 ${initialCls.state}${initialCls.detectedPlatform ? `（前台：${PHONE_PLATFORM_NAMES[initialCls.detectedPlatform]}）` : ""}`,
      true,
    ),
  );

  let finalHumanGate: PhoneHumanGate | null = null;
  let finalScreenState: PhoneScreenState = initialCls.state;

  // Stage 1: Verified iOS Spotlight probe
  if (strategy === "auto" || strategy === "spotlight") {
    const unresolved = targetPlatforms.filter((p) => appMap.get(p)?.installState === "unknown");
    if (unresolved.length > 0) {
      const spOpenRes = await openVerifiedIosSpotlight(ctx, deviceType, serial, trace, "discovering", initialObs);
      if (spOpenRes.humanGate) {
        finalHumanGate = spOpenRes.humanGate;
        finalScreenState = spOpenRes.humanGate.reason === "device_locked" ? "device_locked" : "human_gate";
      } else if (spOpenRes.opened) {
        for (const platform of unresolved) {
          const entry = PHONE_APP_CATALOG[platform];
          const probe = await probePlatformInSpotlight(
            ctx,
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
          appMap.set(platform, {
            platform,
            platformName: entry.platformName,
            installState:
              parsed.installState === "not_installed" && !parsed.authoritative ? "unknown" : parsed.installState,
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
            checkedAt: ctx.now().toISOString(),
          });
          trace.push(
            ctx.makeTrace(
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
        if (!finalHumanGate) {
          await closeIosSpotlight(ctx, deviceType, serial);
        }
      }
    }
  }

  // Stage 2: Visual Home-Screen Page Sweep (+ Multimodal VLM Co-Pilot)
  const hasRemainingUnknown = targetPlatforms.some((p) => appMap.get(p)?.installState === "unknown");
  const needsHomeSweep = !finalHumanGate && (strategy === "homescreen" || (strategy === "auto" && hasRemainingUnknown));

  if (needsHomeSweep) {
    await ctx.driver.key({ key: "home", deviceType, serial });
    if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));
    await ctx.driver.key({ key: "home", deviceType, serial });
    if (ctx.settleMs > 0) await ctx.sleep(Math.max(ctx.settleMs, 320));

    let prevSha = "";
    let prevSig: Set<string> = new Set();
    let vlmCallsUsed = 0;
    const sweepStartMs = ctx.now().getTime();
    for (let page = 0; page < MAX_HOME_SWEEP_PAGES; page += 1) {
      if (page > 0 && ctx.now().getTime() - sweepStartMs > MAX_SWEEP_BUDGET_MS) {
        trace.push(
          ctx.makeTrace(
            "discovering",
            "sweep_budget_reached",
            `桌面扫描已达时间预算上限（第 ${page} 页），提前结束以防请求超时`,
            true,
          ),
        );
        break;
      }
      let pageObs = await ctx.driver.observe({ deviceType, serial });
      if (!pageObs.ok) break;
      const gate = detectHumanGateFromBlocks(pageObs.blocks);
      if (gate && gate.reason === "device_locked") {
        finalHumanGate = gate;
        finalScreenState = "device_locked";
        break;
      }
      pageObs = await exitJiggleModeIfNeeded(ctx, pageObs, deviceType, serial, trace, "discovering", undefined, page > 0);
      if (isIosHomeJiggleMode(pageObs.blocks)) {
        trace.push(
          ctx.makeTrace(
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
            checkedAt: ctx.now().toISOString(),
          });
        }
        pageSpotted.push(icon.platform);
      }

      const stillMissingOnPage = targetPlatforms.filter((p) => appMap.get(p)?.installState === "unknown");
      if (
        stillMissingOnPage.length > 0 &&
        vlmCallsUsed < MAX_SWEEP_VLM_CALLS &&
        ctx.visionAdvisor &&
        pageObs.imagePath &&
        pageCls.state === "home_screen"
      ) {
        vlmCallsUsed += 1;
        const vlmRes = await ctx.visionAdvisor.locateAppsOnScreen({
          imagePath: pageObs.imagePath,
          blocks: pageObs.blocks,
          targetPlatforms: stillMissingOnPage,
          context: "home_screen",
          settings: options.visionModel,
        });
        if (vlmRes.jiggleMode) {
          trace.push(
            ctx.makeTrace(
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
              checkedAt: ctx.now().toISOString(),
            });
            pageSpotted.push(vlmIcon.platform);
            trace.push(
              ctx.makeTrace(
                "discovering",
                "homescreen_vlm_match",
                `视觉模型（${vlmRes.modelName ?? "VLM"}）在桌面第 ${page + 1} 页识别到 ${PHONE_PLATFORM_NAMES[vlmIcon.platform]}`,
                true,
              ),
            );
          }
        }
      }

      const spottedNames = [...new Set(pageSpotted)].map((p) => PHONE_PLATFORM_NAMES[p]).join("、");
      trace.push(
        ctx.makeTrace(
          "discovering",
          "homescreen_scan",
          spottedNames ? `桌面第 ${page + 1} 页发现：${spottedNames}` : `桌面第 ${page + 1} 页扫描完成，未发现招聘 App 图标`,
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
  }

  const apps = targetPlatforms.map((p) => appMap.get(p)!);
  ctx.driver.updateDiscoveryCache?.(apps, initialCls.detectedPlatform, ctx.now().toISOString(), deviceType);

  return {
    ok: !finalHumanGate,
    ...(finalHumanGate ? { error: finalHumanGate.reason } : {}),
    deviceType,
    strategy,
    elapsedMs: Math.max(1, ctx.now().getTime() - startedMs),
    apps,
    activePlatform: initialCls.detectedPlatform,
    screenState: finalScreenState,
    humanGate: finalHumanGate,
    trace,
  };
}
