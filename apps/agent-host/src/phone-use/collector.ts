import { randomInt, randomUUID } from "node:crypto";
import type { PhoneDriver } from "./driver.js";
import {
  classifyScreenState,
  createPhoneNavigator,
  type PhoneNavigator,
} from "./navigator.js";
import {
  extractJobDetailText,
  isForbiddenWriteActionText,
  normalizeJobDedupKey,
} from "./platform-parsers.js";
import {
  PHONE_PLATFORM_NAMES,
  PhoneUseError,
  type PhoneActionTraceEntry,
  type PhoneCollectedJob,
  type PhoneCollectPhase,
  type PhoneCollectSessionState,
  type PhoneCollectStartOptions,
  type PhoneHumanGate,
  type PhoneObserveResult,
  type PhoneVisionModelSettings,
} from "./types.js";
import type { PhoneVisionAdvisor } from "./vision-advisor.js";
import type { VisionBridge } from "./vision-bridge.js";

const MAX_TRACE_ENTRIES = 30;

export interface PhoneCollectorDeps {
  driver: PhoneDriver;
  navigator?: PhoneNavigator;
  visionBridge?: Pick<VisionBridge, "checkStability" | "checkScrollDelta">;
  visionAdvisor?: PhoneVisionAdvisor;
  sleep?: (ms: number) => Promise<void>;
  readingDelayMs?: () => number;
  stabilityPollDelayMs?: number;
  detailSettleDelayMs?: number;
  now?: () => Date;
}

export interface PhoneJobCollector {
  startCollection(
    ownerId: string,
    options: PhoneCollectStartOptions,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  getCollectionStatus(
    ownerId: string,
    sessionId?: string,
  ): { ok: boolean; session: PhoneCollectSessionState | null };
  stepCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  resumeCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  stopCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  close(): Promise<void>;
}

interface InternalSession {
  state: PhoneCollectSessionState;
  visionModel?: PhoneVisionModelSettings;
  seenDedupKeys: Set<string>;
  lastFramePath: string | undefined;
  consecutiveEmptyScrolls: number;
  navigationReady: boolean;
  searchApplied: boolean;
  stopRequested: boolean;
  stepChain: Promise<void>;
  autoLoopPromise: Promise<void> | null;
}

function formatHumanGateMessage(gate: PhoneHumanGate): string {
  switch (gate.reason) {
    case "captcha":
      return `检测到验证码或滑块验证（${gate.matchedText}），已立即暂停自动化。请在手机镜像中手动完成验证后点击「继续采集」。`;
    case "login":
      return `检测到平台登录拦截（${gate.matchedText}），已立即暂停自动化。请在手机镜像中手动登录后点击「继续采集」。`;
    case "risk_control":
      return `检测到平台访问频率或风控提示（${gate.matchedText}），已立即暂停自动化。请人工核查后再决定是否继续。`;
    case "device_locked":
      return `检测到手机锁屏或镜像连接中断（${gate.matchedText}），请解锁手机并恢复镜像后继续。`;
    case "confirm_action":
      return `已拦截敏感写入动作（${gate.matchedText}），职位采集保持严格只读。`;
  }
}

function cloneSessionState(state: PhoneCollectSessionState): PhoneCollectSessionState {
  return {
    ...state,
    jobs: state.jobs.map((job) => ({ ...job, tags: [...job.tags] })),
    humanGate: state.humanGate ? { ...state.humanGate } : null,
    trace: state.trace.map((entry) => ({ ...entry })),
  };
}

export function createPhoneJobCollector(deps: PhoneCollectorDeps): PhoneJobCollector {
  const { driver, visionBridge } = deps;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const readingDelayMs = deps.readingDelayMs ?? (() => randomInt(320, 581));
  const stabilityPollDelayMs = deps.stabilityPollDelayMs ?? 180;
  const detailSettleDelayMs = deps.detailSettleDelayMs ?? 360;
  const now = deps.now ?? (() => new Date());
  const navigator =
    deps.navigator ??
    createPhoneNavigator({
      driver,
      ...(deps.visionAdvisor ? { visionAdvisor: deps.visionAdvisor } : {}),
      sleep,
      now,
      settleMs: detailSettleDelayMs > 0 ? 320 : 0,
      launchSettleMs: detailSettleDelayMs > 0 ? 600 : 0,
      searchSettleMs: detailSettleDelayMs > 0 ? 600 : 0,
      reconnectSettleMs: detailSettleDelayMs > 0 ? 2200 : 0,
    });

  const ownerSessions = new Map<string, Map<string, InternalSession>>();
  const latestSessionByOwner = new Map<string, string>();
  let closed = false;

  const lookupSession = (ownerId: string, sessionId?: string): InternalSession | null => {
    const map = ownerSessions.get(ownerId);
    if (!map) return null;
    const targetId = sessionId ?? latestSessionByOwner.get(ownerId);
    if (!targetId) return null;
    return map.get(targetId) ?? null;
  };

  const appendTrace = (
    session: InternalSession,
    phase: PhoneCollectPhase,
    action: string,
    detail: string,
    ok: boolean,
  ): void => {
    session.state.trace.push({
      at: now().toISOString(),
      phase,
      action,
      detail,
      ok,
    });
    if (session.state.trace.length > MAX_TRACE_ENTRIES) {
      session.state.trace.splice(0, session.state.trace.length - MAX_TRACE_ENTRIES);
    }
  };

  const appendExternalTrace = (
    session: InternalSession,
    entries: readonly PhoneActionTraceEntry[],
  ): void => {
    for (const entry of entries) {
      session.state.trace.push({ ...entry });
    }
    if (session.state.trace.length > MAX_TRACE_ENTRIES) {
      session.state.trace.splice(0, session.state.trace.length - MAX_TRACE_ENTRIES);
    }
  };

  const waitForFrameStability = async (session: InternalSession, maxPolls = 3): Promise<void> => {
    if (!visionBridge || !session.lastFramePath) return;
    let prevPath = session.lastFramePath;
    for (let poll = 0; poll < maxPolls; poll += 1) {
      if (session.stopRequested || closed) return;
      const snap = await driver.snapshotOnly({
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      if (!snap.ok || !snap.imagePath) return;
      const check = await visionBridge.checkStability(prevPath, snap.imagePath);
      prevPath = snap.imagePath;
      session.lastFramePath = snap.imagePath;
      if (check.stable) return;
      await sleep(stabilityPollDelayMs);
    }
  };

  const pauseSessionForHuman = (session: InternalSession, gate: PhoneHumanGate): void => {
    const ts = now().toISOString();
    session.state.status = "paused_for_human";
    session.state.phase = "paused_for_human";
    session.state.screenState = gate.reason === "device_locked" ? "device_locked" : "human_gate";
    session.state.humanGate = { ...gate };
    session.state.pauseReason = gate.reason;
    session.state.pauseMessage = formatHumanGateMessage(gate);
    session.state.updatedAt = ts;
    appendTrace(
      session,
      "paused_for_human",
      `human_gate_${gate.reason}`,
      `已暂停等待人工处理（${gate.matchedText}）`,
      false,
    );
  };

  const failSession = (
    session: InternalSession,
    errorCode: string,
    humanMessage?: string,
  ): void => {
    const ts = now().toISOString();
    session.state.status = "error";
    session.state.phase = "error";
    session.state.lastError = errorCode;
    if (humanMessage) {
      session.state.pauseMessage = humanMessage;
    }
    session.state.updatedAt = ts;
    session.state.finishedAt = ts;
    appendTrace(session, "error", errorCode, humanMessage ?? `采集异常：${errorCode}`, false);
  };

  const stopSessionState = (session: InternalSession): void => {
    const ts = now().toISOString();
    session.state.status = "stopped";
    session.state.phase = "stopped";
    session.state.finishedAt = ts;
    session.state.updatedAt = ts;
    appendTrace(session, "stopped", "session_stopped", "采集会话已停止", true);
  };

  /**
   * Autonomous pre-collection navigation:
   * launch app if needed -> dismiss benign popups -> switch to Jobs tab -> search keyword.
   * Returns a reusable PhoneObserveResult if the screen is already on target_app_job_list with no extra actions needed.
   */
  const ensureAutonomousNavigation = async (
    session: InternalSession,
  ): Promise<{ ready: boolean; reusableObs?: PhoneObserveResult }> => {
    const { platform, deviceType, serial, keyword, city } = session.state;
    let mutatedScreen = false;

    const observeAndClassify = async () => {
      const obs = await driver.observe({
        platform,
        deviceType,
        serial,
      });
      if (!obs.ok) {
        failSession(session, obs.error ?? "observe_failed");
        return null;
      }
      if (obs.imagePath) session.lastFramePath = obs.imagePath;
      if (obs.sha256) session.state.lastScreenshotHash = obs.sha256;
      const cls = classifyScreenState(obs.blocks, platform, obs.cards.length);
      session.state.screenState = cls.state;
      session.state.updatedAt = now().toISOString();
      return { obs, cls };
    };

    let current = await observeAndClassify();
    if (!current) return { ready: false };

    if (current.cls.humanGate) {
      pauseSessionForHuman(session, current.cls.humanGate);
      return { ready: false };
    }

    // 1. Launch target app if not currently in target app
    const needsLaunch =
      current.cls.state === "home_screen" ||
      current.cls.state === "spotlight_search" ||
      current.cls.state === "other_app" ||
      current.cls.state === "unknown";

    if (needsLaunch) {
      session.state.phase = "launching_app";
      session.state.updatedAt = now().toISOString();
      const launchRes = await navigator.launchApp({
        platform,
        deviceType,
        serial,
        visionModel: session.visionModel,
      });
      appendExternalTrace(session, launchRes.trace);
      session.state.screenState = launchRes.screenState;

      if (!launchRes.ok && launchRes.error === "app_not_installed") {
        failSession(
          session,
          "app_not_installed",
          launchRes.message ?? `手机未安装 ${session.state.platformName}`,
        );
        return { ready: false };
      }
      if (launchRes.humanGate) {
        pauseSessionForHuman(session, launchRes.humanGate);
        return { ready: false };
      }
      if (!launchRes.ok) {
        failSession(session, launchRes.error ?? "launch_failed", launchRes.message);
        return { ready: false };
      }

      mutatedScreen = true;
      if (session.stopRequested || closed) {
        stopSessionState(session);
        return { ready: false };
      }
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
    }

    // 2. Auto-dismiss up to 2 benign splash/update popups
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (current.cls.state !== "benign_popup" || !current.cls.dismissTarget) break;
      session.state.phase = "dismissing_popup";
      session.state.updatedAt = now().toISOString();
      const tapRes = await driver.tap({
        x: current.cls.dismissTarget.center[0],
        y: current.cls.dismissTarget.center[1],
        deviceType,
        serial,
      });
      appendTrace(
        session,
        "dismissing_popup",
        "dismiss_benign_popup",
        `自动关闭弹窗「${current.cls.dismissTarget.text}」`,
        tapRes.ok,
      );
      mutatedScreen = true;
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      if (session.stopRequested || closed) {
        stopSessionState(session);
        return { ready: false };
      }
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
    }

    // 3. Exit job detail if started inside a detail view (back -> top-left '<' chevron -> VLM)
    if (current.cls.state === "target_app_job_detail") {
      session.state.phase = "navigating_tab";
      await driver.key({ key: "back", deviceType, serial });
      appendTrace(session, "navigating_tab", "exit_detail", "从职位详情页返回职位列表", true);
      mutatedScreen = true;
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
      if (current.cls.state === "target_app_job_detail") {
        await driver.tap({ x: 0.065, y: 0.072, deviceType, serial });
        appendTrace(session, "navigating_tab", "tap_top_left_back", "侧滑未退出详情页，补点左上角返回按钮", true);
        if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
        current = await observeAndClassify();
        if (!current) return { ready: false };
        if (current.cls.humanGate) {
          pauseSessionForHuman(session, current.cls.humanGate);
          return { ready: false };
        }
      }
    }

    // 4. Switch to Jobs tab if on a wrong tab (消息 / 我的 / Home)
    if (current.cls.state === "target_app_wrong_tab") {
      session.state.phase = "navigating_tab";
      session.state.updatedAt = now().toISOString();
      const tabCenter = current.cls.jobTabTarget?.center ?? [0.12, 0.94];
      const tabLabel = current.cls.jobTabTarget?.text ?? "职位";
      const tapRes = await driver.tap({
        x: tabCenter[0],
        y: tabCenter[1],
        deviceType,
        serial,
      });
      appendTrace(
        session,
        "navigating_tab",
        "switch_job_tab",
        `自动切换至「${tabLabel}」职位页`,
        tapRes.ok,
      );
      mutatedScreen = true;
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      if (session.stopRequested || closed) {
        stopSessionState(session);
        return { ready: false };
      }
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
    }

    // 5. Keyword search if requested and not yet applied
    if (keyword && !session.searchApplied) {
      session.state.phase = "searching";
      session.state.updatedAt = now().toISOString();
      const searchRes = await navigator.searchJobs({
        platform,
        keyword,
        ...(city ? { city } : {}),
        deviceType,
        serial,
        visionModel: session.visionModel,
      });
      appendExternalTrace(session, searchRes.trace);
      session.state.screenState = searchRes.screenState;

      if (searchRes.humanGate) {
        pauseSessionForHuman(session, searchRes.humanGate);
        return { ready: false };
      }
      if (!searchRes.ok) {
        failSession(session, searchRes.error ?? "search_failed", searchRes.message);
        return { ready: false };
      }
      session.searchApplied = true;
      if (session.stopRequested || closed) {
        stopSessionState(session);
        return { ready: false };
      }
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
    } else if (mutatedScreen) {
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
    }

    // 6. Multimodal Vision Model (VLM) self-healing pass if still stuck on an intermediate modal/drawer/page
    if (
      (current.cls.detectedPlatform !== platform || current.cls.state !== "target_app_job_list") &&
      deps.visionAdvisor &&
      current.obs.imagePath
    ) {
      const diag = await deps.visionAdvisor.diagnoseStuckScreen({
        imagePath: current.obs.imagePath,
        blocks: current.obs.blocks,
        platform,
        goal: current.cls.state === "target_app_search_input" ? "submit_search" : "reach_job_list",
        ...(keyword ? { keyword } : {}),
        ...(city ? { city } : {}),
        settings: session.visionModel,
      });
      if (diag.action.kind === "pause_human") {
        pauseSessionForHuman(session, {
          reason: diag.action.gateReason,
          matchedText: diag.action.reason,
          confidence: 0.9,
        });
        return { ready: false };
      }
      if (diag.action.kind === "tap") {
        await driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
        appendTrace(
          session,
          "navigating_tab",
          "vlm_self_heal",
          `视觉模型（${diag.modelName ?? "VLM"}）执行页面自愈：${diag.action.reason}`,
          true,
        );
        if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
        current = await observeAndClassify();
        if (!current) return { ready: false };
        if (current.cls.humanGate) {
          pauseSessionForHuman(session, current.cls.humanGate);
          return { ready: false };
        }
      } else if (diag.action.kind === "back" || diag.action.kind === "enter") {
        await driver.key({ key: diag.action.kind, deviceType, serial });
        appendTrace(
          session,
          "navigating_tab",
          "vlm_self_heal",
          `视觉模型（${diag.modelName ?? "VLM"}）触发 ${diag.action.kind} 恢复：${diag.action.reason}`,
          true,
        );
        if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
        current = await observeAndClassify();
        if (!current) return { ready: false };
        if (current.cls.humanGate) {
          pauseSessionForHuman(session, current.cls.humanGate);
          return { ready: false };
        }
      }
    }

    // Mandatory Target-App Job-List Gate before allowing collection to proceed
    if (current.cls.detectedPlatform !== platform || current.cls.state !== "target_app_job_list") {
      failSession(
        session,
        "target_app_not_foreground",
        `未能进入 ${session.state.platformName} 职位列表页（当前画面：${current.cls.state}），已终止采集以防误采非岗位数据。`,
      );
      return { ready: false };
    }

    session.navigationReady = true;
    return {
      ready: true,
      reusableObs: current.obs,
    };
  };

  const executeSingleStep = async (session: InternalSession): Promise<void> => {
    if (closed || session.stopRequested) {
      if (session.state.status === "running") {
        stopSessionState(session);
      }
      return;
    }
    if (session.state.status !== "running") {
      return;
    }

    session.state.stepCount += 1;
    session.state.updatedAt = now().toISOString();

    let obs: PhoneObserveResult | undefined;

    // 0. Autonomous pre-collection navigation (launch -> dismiss popup -> switch tab -> search)
    if (session.state.autoNavigate && !session.navigationReady) {
      const navResult = await ensureAutonomousNavigation(session);
      if (!navResult.ready) {
        return;
      }
      obs = navResult.reusableObs;
    }

    if (session.stopRequested || closed) {
      stopSessionState(session);
      return;
    }

    session.state.phase = "collecting";
    session.state.updatedAt = now().toISOString();

    // 1. Wait for frame stability on initial observation; skip redundant stability polls on subsequent list scrolls
    //    because readingDelayMs + checkScrollDelta already settled the post-scroll frame.
    if (!obs) {
      if (session.state.scrollCount === 0) {
        await waitForFrameStability(session, 3);
        if (session.stopRequested || closed) {
          stopSessionState(session);
          return;
        }
      }

      // 2. Observe current screen (Apple Vision OCR + OpenCV / TS card segmentation)
      obs = await driver.observe({
        platform: session.state.platform,
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
    }

    if (!obs.ok) {
      failSession(session, obs.error ?? "observe_failed");
      return;
    }

    if (obs.imagePath) {
      session.lastFramePath = obs.imagePath;
    }
    if (obs.sha256) {
      session.state.lastScreenshotHash = obs.sha256;
    }

    // 3. Hard HITL Gate: immediately pause on login / CAPTCHA / risk-control / locked screen
    if (obs.humanGate) {
      pauseSessionForHuman(session, obs.humanGate);
      return;
    }

    // Auto-dismiss unexpected benign popup mid-collection if autoNavigate is enabled
    let cls = classifyScreenState(obs.blocks, session.state.platform, obs.cards.length);
    session.state.screenState = cls.state;
    if (session.state.autoNavigate && cls.state === "benign_popup" && cls.dismissTarget) {
      session.state.phase = "dismissing_popup";
      const dismissTap = await driver.tap({
        x: cls.dismissTarget.center[0],
        y: cls.dismissTarget.center[1],
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      appendTrace(
        session,
        "dismissing_popup",
        "dismiss_mid_collect_popup",
        `采集途中自动关闭弹窗「${cls.dismissTarget.text}」`,
        dismissTap.ok,
      );
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      obs = await driver.observe({
        platform: session.state.platform,
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      if (!obs.ok) {
        failSession(session, obs.error ?? "observe_failed");
        return;
      }
      if (obs.humanGate) {
        pauseSessionForHuman(session, obs.humanGate);
        return;
      }
      cls = classifyScreenState(obs.blocks, session.state.platform, obs.cards.length);
      session.state.screenState = cls.state;
      session.state.phase = "collecting";
    }

    // Mid-collection recovery if an accidental tap / splash drifted onto job detail or wrong tab when autoNavigate is enabled
    if (
      session.state.autoNavigate &&
      (cls.state === "target_app_job_detail" || cls.state === "target_app_wrong_tab")
    ) {
      if (cls.state === "target_app_job_detail") {
        await driver.key({
          key: "back",
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        appendTrace(session, "navigating_tab", "recover_from_detail", "采集途中误入详情页，自动返回列表", true);
      } else {
        const tabCenter = cls.jobTabTarget?.center ?? [0.12, 0.94];
        await driver.tap({
          x: tabCenter[0],
          y: tabCenter[1],
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        appendTrace(session, "navigating_tab", "recover_wrong_tab", "采集途中偏离职位页，自动切回职位标签", true);
      }
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      const recObs = await driver.observe({
        platform: session.state.platform,
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      if (recObs.ok) {
        obs = recObs;
        if (obs.humanGate) {
          pauseSessionForHuman(session, obs.humanGate);
          return;
        }
        cls = classifyScreenState(obs.blocks, session.state.platform, obs.cards.length);
        session.state.screenState = cls.state;
      }
      if (cls.state === "target_app_job_detail") {
        await driver.tap({
          x: 0.065,
          y: 0.072,
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
        const recObs2 = await driver.observe({
          platform: session.state.platform,
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        if (recObs2.ok) {
          obs = recObs2;
          cls = classifyScreenState(obs.blocks, session.state.platform, obs.cards.length);
          session.state.screenState = cls.state;
        }
      }
    }

    // Mandatory Foreground & Job-List Gate right before card collection
    if (
      cls.state === "home_screen" ||
      cls.state === "spotlight_search" ||
      cls.state === "target_app_wrong_tab" ||
      cls.state === "target_app_search_input" ||
      cls.state === "target_app_job_detail" ||
      (cls.detectedPlatform !== null && cls.detectedPlatform !== session.state.platform) ||
      (session.state.autoNavigate && cls.detectedPlatform !== session.state.platform)
    ) {
      failSession(
        session,
        "target_app_not_foreground",
        `当前画面不在 ${session.state.platformName} 职位列表，已终止采集以确保数据真实。`,
      );
      return;
    }

    // 4. Collect & deduplicate visible job cards (+ optional read-only detail JD enrichment)
    let newlyAddedThisStep = 0;
    for (const card of obs.cards) {
      if (session.stopRequested || closed) {
        stopSessionState(session);
        return;
      }
      const dedupKey = normalizeJobDedupKey(session.state.platform, card.title, card.company);
      if (session.seenDedupKeys.has(dedupKey)) continue;

      let enrichedCard: PhoneCollectedJob = { ...card, tags: [...card.tags] };

      if (
        session.state.openDetail &&
        card.tapCenter &&
        !isForbiddenWriteActionText(card.title).blocked
      ) {
        session.state.phase = "enriching_detail";
        const tapRes = await driver.tap({
          x: card.tapCenter[0],
          y: card.tapCenter[1],
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        if (tapRes.ok) {
          await sleep(detailSettleDelayMs);
          await waitForFrameStability(session, 2);
          const detailObs = await driver.observe({
            deviceType: session.state.deviceType,
            serial: session.state.serial,
            fast: false,
          });
          if (detailObs.ok) {
            if (detailObs.imagePath) session.lastFramePath = detailObs.imagePath;
            if (detailObs.humanGate) {
              pauseSessionForHuman(session, detailObs.humanGate);
              return;
            }
            const jdText = extractJobDetailText(session.state.platform, detailObs.blocks);
            if (jdText) {
              enrichedCard = {
                ...enrichedCard,
                jdText,
                ...(detailObs.sha256 ? { screenshotHash: detailObs.sha256 } : {}),
              };
            }
          }
          // Return to list strictly read-only (with top-left '<' chevron fallback if edge-swipe stays on detail page)
          await driver.key({
            key: "back",
            deviceType: session.state.deviceType,
            serial: session.state.serial,
          });
          await sleep(detailSettleDelayMs);
          await waitForFrameStability(session, 2);
          if (detailObs.ok && detailSettleDelayMs > 0) {
            const backCheck = await driver.observe({
              platform: session.state.platform,
              deviceType: session.state.deviceType,
              serial: session.state.serial,
              fast: true,
            });
            if (backCheck.ok) {
              const backCls = classifyScreenState(
                backCheck.blocks,
                session.state.platform,
                backCheck.cards.length,
              );
              if (backCls.state === "target_app_job_detail") {
                await driver.tap({
                  x: 0.065,
                  y: 0.072,
                  deviceType: session.state.deviceType,
                  serial: session.state.serial,
                });
                appendTrace(
                  session,
                  "enriching_detail",
                  "detail_back_chevron_fallback",
                  "侧滑未退出详情页，补点左上角返回箭头回到职位列表",
                  true,
                );
                await sleep(detailSettleDelayMs);
              }
            }
          }
        }
        session.state.phase = "collecting";
      }

      session.seenDedupKeys.add(dedupKey);
      session.state.jobs.push(enrichedCard);
      newlyAddedThisStep += 1;
      session.state.updatedAt = now().toISOString();

      // 5. Target job count reached -> complete immediately without unnecessary scrolling
      if (session.state.jobs.length >= session.state.maxJobs) {
        const ts = now().toISOString();
        session.state.status = "completed";
        session.state.phase = "completed";
        session.state.updatedAt = ts;
        session.state.finishedAt = ts;
        appendTrace(
          session,
          "completed",
          "target_jobs_reached",
          `已采集 ${session.state.jobs.length}/${session.state.maxJobs} 条职位，采集完成`,
          true,
        );
        return;
      }
    }

    if (newlyAddedThisStep > 0) {
      session.consecutiveEmptyScrolls = 0;
      appendTrace(
        session,
        "collecting",
        "cards_collected",
        `本屏新增 ${newlyAddedThisStep} 条职位（累计 ${session.state.jobs.length}/${session.state.maxJobs}）`,
        true,
      );
    } else {
      session.consecutiveEmptyScrolls += 1;
      // If 2 consecutive steps yielded 0 new jobs, ask Multimodal Vision Model if an unlisted modal/drawer is blocking the list
      if (
        session.consecutiveEmptyScrolls >= 2 &&
        deps.visionAdvisor &&
        obs.imagePath &&
        !session.stopRequested &&
        !closed
      ) {
        const diag = await deps.visionAdvisor.diagnoseStuckScreen({
          imagePath: obs.imagePath,
          blocks: obs.blocks,
          platform: session.state.platform,
          goal: "dismiss_popup",
          settings: session.visionModel,
        });
        if (diag.action.kind === "pause_human") {
          pauseSessionForHuman(session, {
            reason: diag.action.gateReason,
            matchedText: diag.action.reason,
            confidence: 0.9,
          });
          return;
        }
        if (diag.action.kind === "tap") {
          await driver.tap({
            x: diag.action.x,
            y: diag.action.y,
            deviceType: session.state.deviceType,
            serial: session.state.serial,
          });
          appendTrace(
            session,
            "dismissing_popup",
            "vlm_unstuck_collect",
            `视觉模型（${diag.modelName ?? "VLM"}）关闭遮挡层恢复采集：${diag.action.reason}`,
            true,
          );
          session.consecutiveEmptyScrolls = 0;
          if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
          return;
        }
      }
    }

    if (session.state.scrollCount >= session.state.maxScrolls) {
      const ts = now().toISOString();
      session.state.status = "completed";
      session.state.phase = "completed";
      session.state.updatedAt = ts;
      session.state.finishedAt = ts;
      appendTrace(
        session,
        "completed",
        "max_scrolls_reached",
        `已达最大翻页次数（${session.state.maxScrolls}），共采集 ${session.state.jobs.length} 条职位`,
        true,
      );
      return;
    }

    // 6. Swipe upward with brisk multi-page stride (~3 fresh cards + 1-card overlap) & OpenCV scroll-delta bottom check
    const preSwipeImage = obs.imagePath;
    const swipeRes = await driver.swipe({
      from: [0.5, 0.8],
      to: [0.5, 0.2],
      durationMs: 260,
      deviceType: session.state.deviceType,
      serial: session.state.serial,
    });
    if (!swipeRes.ok) {
      failSession(session, swipeRes.error ?? "swipe_failed");
      return;
    }

    session.state.scrollCount += 1;
    session.state.updatedAt = now().toISOString();

    const waitMs = Math.max(0, readingDelayMs());
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    if (session.stopRequested || closed) {
      stopSessionState(session);
      return;
    }

    if (visionBridge && preSwipeImage) {
      const postSnap = await driver.snapshotOnly({
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      if (postSnap.ok && postSnap.imagePath) {
        session.lastFramePath = postSnap.imagePath;
        const delta = await visionBridge.checkScrollDelta(preSwipeImage, postSnap.imagePath);
        if (delta.reachedBottom) {
          session.state.consecutiveBottomCount += 1;
        } else {
          session.state.consecutiveBottomCount = 0;
        }
        if (session.state.consecutiveBottomCount >= 2) {
          const ts = now().toISOString();
          session.state.status = "completed";
          session.state.phase = "completed";
          session.state.updatedAt = ts;
          session.state.finishedAt = ts;
          appendTrace(
            session,
            "completed",
            "reached_list_bottom",
            `列表已触底，共采集 ${session.state.jobs.length} 条职位`,
            true,
          );
        }
      }
    }
  };

  const enqueueStep = (session: InternalSession): Promise<void> => {
    const next = session.stepChain.then(() => executeSingleStep(session));
    session.stepChain = next.catch(() => {});
    return next;
  };

  const launchAutoLoop = (session: InternalSession): void => {
    if (session.autoLoopPromise) return;
    const loop = (async () => {
      while (!closed && !session.stopRequested && session.state.status === "running") {
        await enqueueStep(session);
      }
    })().finally(() => {
      if (session.autoLoopPromise === loop) {
        session.autoLoopPromise = null;
      }
    });
    session.autoLoopPromise = loop;
  };

  const startCollection: PhoneJobCollector["startCollection"] = async (ownerId, options) => {
    let map = ownerSessions.get(ownerId);
    if (!map) {
      map = new Map();
      ownerSessions.set(ownerId, map);
    }

    // Stop any previously active session for this owner so two collectors never collide
    for (const prev of map.values()) {
      if (prev.state.status === "running") {
        prev.stopRequested = true;
        prev.state.status = "stopped";
        prev.state.phase = "stopped";
        prev.state.finishedAt = now().toISOString();
        prev.state.updatedAt = prev.state.finishedAt;
      }
    }

    const ts = now().toISOString();
    const sessionId = `phone-collect-${randomUUID()}`;
    const maxJobs = Math.min(50, Math.max(1, Math.trunc(options.maxJobs ?? 20)));
    const maxScrolls = Math.min(30, Math.max(1, Math.trunc(options.maxScrolls ?? 12)));
    const autoRun = options.autoRun === true;
    const autoNavigate = options.autoNavigate !== false;
    const keyword = options.keyword?.trim() || undefined;
    const city = options.city?.trim() || undefined;
    const platformName = PHONE_PLATFORM_NAMES[options.platform];

    const internal: InternalSession = {
      state: {
        sessionId,
        ownerId,
        platform: options.platform,
        platformName,
        ...(options.deviceType ? { deviceType: options.deviceType } : {}),
        ...(options.serial ? { serial: options.serial } : {}),
        status: "running",
        maxJobs,
        openDetail: options.openDetail === true,
        maxScrolls,
        autoRun,
        ...(keyword ? { keyword } : {}),
        ...(city ? { city } : {}),
        autoNavigate,
        phase: autoNavigate ? "launching_app" : "collecting",
        trace: [
          {
            at: ts,
            phase: "idle",
            action: "session_started",
            detail: `启动 ${platformName} 职位采集${keyword ? `（关键词：${keyword}${city ? ` · ${city}` : ""}）` : ""}`,
            ok: true,
          },
        ],
        scrollCount: 0,
        stepCount: 0,
        consecutiveBottomCount: 0,
        jobs: [],
        humanGate: null,
        startedAt: ts,
        updatedAt: ts,
      },
      ...(options.visionModel ? { visionModel: options.visionModel } : {}),
      seenDedupKeys: new Set(),
      lastFramePath: undefined,
      consecutiveEmptyScrolls: 0,
      navigationReady: !autoNavigate,
      searchApplied: !keyword,
      stopRequested: false,
      stepChain: Promise.resolve(),
      autoLoopPromise: null,
    };

    // Bounded history per owner (keep latest 10 sessions)
    if (map.size >= 10) {
      const firstKey = map.keys().next().value;
      if (firstKey) map.delete(firstKey);
    }

    map.set(sessionId, internal);
    latestSessionByOwner.set(ownerId, sessionId);

    if (autoRun) {
      launchAutoLoop(internal);
    }

    return { ok: true, session: cloneSessionState(internal.state) };
  };

  const getCollectionStatus: PhoneJobCollector["getCollectionStatus"] = (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    return {
      ok: true,
      session: found ? cloneSessionState(found.state) : null,
    };
  };

  const stepCollection: PhoneJobCollector["stepCollection"] = async (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    if (!found) {
      throw new PhoneUseError("collect_session_not_found", 404);
    }
    if (found.state.status === "running") {
      await enqueueStep(found);
    }
    return { ok: true, session: cloneSessionState(found.state) };
  };

  const resumeCollection: PhoneJobCollector["resumeCollection"] = async (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    if (!found) {
      throw new PhoneUseError("collect_session_not_found", 404);
    }
    if (found.state.status === "paused_for_human" || found.state.status === "error") {
      found.stopRequested = false;
      found.state.status = "running";
      found.state.phase = found.navigationReady ? "collecting" : "launching_app";
      found.state.humanGate = null;
      delete found.state.pauseReason;
      delete found.state.pauseMessage;
      delete found.state.lastError;
      delete found.state.finishedAt;
      found.state.updatedAt = now().toISOString();
      appendTrace(found, found.state.phase, "session_resumed", "人工处理完成，继续采集", true);
      if (found.state.autoRun) {
        launchAutoLoop(found);
      }
    }
    return { ok: true, session: cloneSessionState(found.state) };
  };

  const stopCollection: PhoneJobCollector["stopCollection"] = async (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    if (!found) {
      throw new PhoneUseError("collect_session_not_found", 404);
    }
    found.stopRequested = true;
    if (found.state.status === "running" || found.state.status === "paused_for_human") {
      stopSessionState(found);
    }
    if (found.autoLoopPromise) {
      await found.autoLoopPromise.catch(() => {});
    }
    return { ok: true, session: cloneSessionState(found.state) };
  };

  const close = async (): Promise<void> => {
    closed = true;
    const pendingLoops: Promise<void>[] = [];
    for (const map of ownerSessions.values()) {
      for (const s of map.values()) {
        s.stopRequested = true;
        if (s.autoLoopPromise) pendingLoops.push(s.autoLoopPromise);
      }
    }
    await Promise.allSettled(pendingLoops);
  };

  return {
    startCollection,
    getCollectionStatus,
    stepCollection,
    resumeCollection,
    stopCollection,
    close,
  };
}
