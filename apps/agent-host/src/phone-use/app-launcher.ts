import { PHONE_APP_CATALOG } from "./app-catalog.js";
import { sweepIosHomeForAppLaunch } from "./ios-home-sweep-launcher.js";
import { closeIosSpotlight, openVerifiedIosSpotlight, parseIosSpotlightDiscovery, probePlatformInSpotlight } from "./ios-spotlight.js";
import { exitJiggleModeIfNeeded, isSpotlightOpen, tryReconnectContinuityIfEnded } from "./ios-surface-guards.js";
import { hasPinyinCandidateBar, hasRecruitmentDetailChrome, type PhoneNavigatorContext } from "./navigator-types.js";
import { classifyScreenState, dismissBenignPopups } from "./screen-classifier.js";
import type {
  PhoneActionTraceEntry,
  PhoneAppLaunchOptions,
  PhoneAppLaunchResult,
  PhoneDeviceType,
  PhoneDiscoveredApp,
  PhoneObserveResult,
  PhonePlatform,
  PhoneScreenState,
} from "./types.js";

export async function verifyForegroundAfterLaunch(
  ctx: PhoneNavigatorContext,
  platform: PhonePlatform,
  deviceType: PhoneDeviceType,
  serial: string | undefined,
  trace: PhoneActionTraceEntry[],
  existingApps: readonly PhoneDiscoveredApp[] | undefined,
  initialObs?: PhoneObserveResult,
): Promise<PhoneAppLaunchResult> {
  const catalog = PHONE_APP_CATALOG[platform];
  let lastState: PhoneScreenState = "unknown";

  for (let poll = 0; poll < 4; poll += 1) {
    let vObs: PhoneObserveResult;
    if (poll === 0 && initialObs?.ok) {
      vObs = initialObs;
    } else {
      if (ctx.launchSettleMs > 0) await ctx.sleep(ctx.launchSettleMs);
      vObs = await ctx.driver.observe({ platform, deviceType, serial });
    }
    if (!vObs.ok) {
      lastState = "unknown";
      continue;
    }
    const vCls = classifyScreenState(vObs.blocks, platform, vObs.cards.length);
    lastState = vCls.state;

    if (vCls.humanGate) {
      trace.push(
        ctx.makeTrace(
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
      const dismissTap = await ctx.driver.tap({
        x: vCls.dismissTarget.center[0],
        y: vCls.dismissTarget.center[1],
        deviceType,
        serial,
      });
      trace.push(
        ctx.makeTrace(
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
        ...(existingApps ?? []).filter((a) => a.platform !== platform).map((a) => ({ ...a, active: false })),
        {
          platform,
          platformName: catalog.platformName,
          installState: "installed",
          active: true,
          discoveryMethod: deviceType === "android-scrcpy" ? "adb-pm" : "foreground-ocr",
          checkedAt: ctx.now().toISOString(),
        },
      ];
      ctx.driver.updateDiscoveryCache?.(updatedCache, platform, ctx.now().toISOString());
      trace.push(
        ctx.makeTrace(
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
    ctx.makeTrace(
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
}

export async function runLaunchApp(
  ctx: PhoneNavigatorContext,
  options: PhoneAppLaunchOptions,
): Promise<PhoneAppLaunchResult> {
  const { platform, serial } = options;
  const catalog = PHONE_APP_CATALOG[platform];
  const trace: PhoneActionTraceEntry[] = [];

  const status = await ctx.driver.getStatus();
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

  const verifyFg = (
    p: PhonePlatform,
    dt: PhoneDeviceType,
    s: string | undefined,
    tr: PhoneActionTraceEntry[],
    existing: readonly PhoneDiscoveredApp[] | undefined,
    initObs?: PhoneObserveResult,
  ) => verifyForegroundAfterLaunch(ctx, p, dt, s, tr, existing, initObs);

  // ── Android Launch ──
  if (deviceType === "android-scrcpy") {
    const pkgSet = ctx.driver.listAndroidPackages ? await ctx.driver.listAndroidPackages(serial) : new Set<string>();
    const matchedPkg = catalog.androidPackages.find((p) => pkgSet.has(p));

    if (pkgSet.size > 0 && !matchedPkg) {
      trace.push(ctx.makeTrace("launching_app", "android_not_installed", `Android 设备未安装 ${catalog.platformName}`, false));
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

    const fgPkg = ctx.driver.getAndroidForegroundPackage ? await ctx.driver.getAndroidForegroundPackage(serial) : null;
    const pkgToLaunch = matchedPkg ?? catalog.androidPackages[0]!;

    if (fgPkg && fgPkg === pkgToLaunch) {
      trace.push(ctx.makeTrace("launching_app", "already_foreground", `${catalog.platformName} 已在前台`, true));
      const { cls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace);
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

    const launchRes = ctx.driver.launchAndroidPackage
      ? await ctx.driver.launchAndroidPackage(pkgToLaunch, serial)
      : { ok: false, error: "android_launch_unsupported" };
    if (!launchRes.ok) {
      trace.push(
        ctx.makeTrace("launching_app", "android_launch_failed", `启动 ${pkgToLaunch} 失败：${launchRes.error ?? "unknown"}`, false),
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
      ctx.makeTrace("launching_app", "android_monkey_launch", `已通过 adb 启动 ${catalog.platformName} (${pkgToLaunch})`, true),
    );
    return verifyFg(platform, deviceType, serial, trace, status.discoveredApps);
  }

  // ── iOS Launch (Foreground -> Home Icon -> Verified Spotlight -> Home Sweep) ──
  let obs = await ctx.driver.observe({ platform, deviceType, serial });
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

  obs = await tryReconnectContinuityIfEnded(ctx, obs, platform, deviceType, serial, trace);
  obs = await exitJiggleModeIfNeeded(ctx, obs, deviceType, serial, trace, "launching_app", platform);

  const cls = classifyScreenState(obs.blocks, platform, obs.cards.length);
  if (cls.humanGate) {
    trace.push(
      ctx.makeTrace(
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
    trace.push(ctx.makeTrace("launching_app", "already_foreground", `${catalog.platformName} 已在前台运行`, true));
    const { cls: afterCls } = await dismissBenignPopups(ctx, platform, deviceType, serial, trace, obs);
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

  // The app header can be missed in a single OCR frame. Verify again before
  // considering a launcher action on a screen displaying job detail controls.
  if (cls.detectedPlatform === null && hasRecruitmentDetailChrome(obs.blocks)) {
    return verifyFg(platform, deviceType, serial, trace, status.discoveredApps, obs);
  }

  // 2. Visible icon on current Home Screen
  const visibleIcon = cls.state === "home_screen" ? cls.visibleAppIcons.find((i) => i.platform === platform) : undefined;
  if (visibleIcon) {
    const tapRes = await ctx.driver.tap({
      x: visibleIcon.iconCenter[0],
      y: visibleIcon.iconCenter[1],
      deviceType,
      serial,
    });
    trace.push(
      ctx.makeTrace(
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
    return verifyFg(platform, deviceType, serial, trace, status.discoveredApps);
  }

  // 3. Verified Spotlight Launch
  const spOpenRes = await openVerifiedIosSpotlight(ctx, deviceType, serial, trace, "launching_app", obs);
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
      ctx,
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
      if (spParsed.installState === "not_installed" && spParsed.authoritative) {
        await closeIosSpotlight(ctx, deviceType, serial);
        const existingCache = (status.discoveredApps ?? []).filter((a) => a.platform !== platform);
        ctx.driver.updateDiscoveryCache?.(
          [
            ...existingCache,
            {
              platform,
              platformName: catalog.platformName,
              installState: "not_installed",
              active: false,
              discoveryMethod: "ios-spotlight",
              checkedAt: ctx.now().toISOString(),
            },
          ],
          null,
          ctx.now().toISOString(),
        );
        trace.push(ctx.makeTrace("launching_app", "spotlight_not_installed", `手机未安装 ${catalog.platformName}`, false));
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
        const pinyinStillOpen = Boolean(probe.obs && hasPinyinCandidateBar(probe.obs.blocks));
        if (pinyinStillOpen) {
          const commit = await ctx.driver.key({ key: "enter", deviceType, serial });
          if (ctx.settleMs > 0) await ctx.sleep(ctx.settleMs);
          const confirmed = await ctx.driver.observe({ platform, deviceType, serial });
          if (!commit.ok || !confirmed.ok || confirmed.humanGate || hasPinyinCandidateBar(confirmed.blocks) ||
              parseIosSpotlightDiscovery(platform, confirmed.blocks).installState !== "installed") {
            return verifyFg(platform, deviceType, serial, trace, status.discoveredApps, confirmed);
          }
        }
        const enterRes = await ctx.driver.key({ key: "enter", deviceType, serial });
        trace.push(
          ctx.makeTrace(
            "launching_app",
            "spotlight_enter_launch",
            `通过 Enter 后台启动 Spotlight 匹配项 ${catalog.platformName}`,
            enterRes.ok,
          ),
        );

        let checkObs: PhoneObserveResult | undefined;
        if (enterRes.ok) {
          if (ctx.launchSettleMs > 0) await ctx.sleep(Math.min(ctx.launchSettleMs, 550));
          checkObs = await ctx.driver.observe({ platform, deviceType, serial });
          if (checkObs.ok && !isSpotlightOpen(checkObs.blocks)) {
            return verifyFg(platform, deviceType, serial, trace, status.discoveredApps, checkObs);
          }
        }

        if (!enterRes.ok) checkObs = await ctx.driver.observe({ platform, deviceType, serial });
        const currentHit = checkObs?.ok && !checkObs.humanGate
          ? parseIosSpotlightDiscovery(platform, checkObs.blocks) : undefined;
        if (currentHit?.installState === "installed" && currentHit.tapCenter) {
          const tapRes = await ctx.driver.tap({
            x: currentHit.tapCenter[0],
            y: currentHit.tapCenter[1],
            deviceType,
            serial,
          });
          trace.push(
            ctx.makeTrace("launching_app", "spotlight_launch", `点击 Spotlight 匹配项启动 ${catalog.platformName}`, tapRes.ok),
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
          return verifyFg(platform, deviceType, serial, trace, status.discoveredApps);
        }

        if (enterRes.ok) {
          return verifyFg(platform, deviceType, serial, trace, status.discoveredApps, checkObs?.ok ? checkObs : undefined);
        }
      }
    }

    await closeIosSpotlight(ctx, deviceType, serial);
  }

  // 4. Visual Home Screen + Folder Sweep Fallback
  return sweepIosHomeForAppLaunch(ctx, {
    platform,
    deviceType,
    serial,
    visionModel: options.visionModel,
    trace,
    discoveredApps: status.discoveredApps,
    initialLastState: cls.state,
    verifyForeground: verifyFg,
  });
}
