import { randomInt, randomUUID } from "node:crypto";
import { initialPhoneSearchQuery, projectPhoneCollectionAgUi, supportsPhoneSearchStack, type TaskAgUiProjection } from "@better-me/agent-contracts";
import { phoneCollectionSessionId } from "../hardware/collection-request.js";
import { authorizePhoneOperation, guardDiscoveryAdapter, phoneRequestScope } from "./discovery-operations.js";
import type { PhoneDriver } from "./driver.js";
import { tryReconnectContinuityIfEnded } from "./ios-surface-guards.js";
import { createNavigatorContext, matchesNavigationControl } from "./navigator-types.js";
import { PhoneCollectionMemory } from "./collection-memory.js";
import { reconcilePhoneJobEvidence } from "./job-evidence.js";
import { assessPhoneJobTarget, phoneSearchQueries, PHONE_REVIEW_PROCEDURE_VERSION } from "./job-target.js";
import { DEFAULT_SCROLLS, MAX_SCROLLS, SEARCH_WINDOW, adaptiveScrollLimit, nextSearchBudget, type SearchYield } from "./search-budget.js";
import {
  classifyScreenState,
  createPhoneNavigator,
  type PhoneNavigator,
} from "./navigator.js";
import {
  extractJobDetailText,
  isForbiddenWriteActionText,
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
  type PhonePlatform,
  type PhoneVisionModelSettings,
} from "./types.js";
import type { PhoneVisionAdvisor } from "./vision-advisor.js";
import type { VisionBridge } from "./vision-bridge.js";

const MAX_TRACE_ENTRIES = 30;
const MAX_NAVIGATION_RETRIES = 2;
const MAX_RECONNECT_POLLS = 8;
const RETRYABLE_NAVIGATION_ERRORS = new Set([
  "search_editor_unverified", "search_clear_unverified", "search_text_unverified",
  "search_ime_unverified", "search_not_verified", "launch_verification_failed",
  "target_app_not_foreground", "observe_failed", "vision_ocr_failed",
  "ios_snapshot_failed", "ios_frame_unavailable", "screenshot_timeout",
]);
const MAX_REVIEWED_JOBS = 500;

export interface PhoneCollectorDeps {
  memory?: PhoneCollectionMemory;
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
  getCollectionProgress(ownerId: string, sessionId: string): TaskAgUiProjection | null;
  stepCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  pauseCollection(ownerId: string, sessionId?: string): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  resumeCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  stopCollection(
    ownerId: string,
    sessionId?: string,
  ): Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  reviewJob(ownerId: string, sessionId: string, jobId: string, action: "exclude" | "restore"):
    Promise<{ ok: boolean; session: PhoneCollectSessionState }>;
  updateCriteria(ownerId: string, sessionId: string, expectedVersion: number, minMonthlyCny: number | null):
    Promise<{ ok: true; session: PhoneCollectSessionState }>;
  withReviewedJobs<T>(ownerId: string, sessionId: string, expectedVersion: number, jobIds: string[],
    apply: (jobs: PhoneCollectedJob[]) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

interface InternalSession {
  revision: number;
  state: PhoneCollectSessionState & { reviewedJobs: PhoneCollectedJob[] };
  requester?: string;
  visionModel?: PhoneVisionModelSettings;
  reviewedById: Map<string, PhoneCollectedJob>;
  lastFramePath: string | undefined;
  previousListImage?: string;
  consecutiveEmptyScrolls: number;
  reconnectPolls: number;
  navigationRetries: number;
  navigationReady: boolean;
  searchApplied: boolean;
  searchQuery?: string;
  lastVerifiedQuery?: string;
  recentPages: SearchYield[];
  budgetAdviceCalls: number;
  triedQueries: Set<string>;
  searchAdviceCalls: number;
  stopRequested: boolean;
  resumeGeneration: number;
  stepChain: Promise<void>;
  autoLoopPromise: Promise<void> | null;
  allApps: boolean;
  needsDiscovery: boolean;
  platformQueue: PhonePlatform[];
  currentPlatformIndex: number;
  currentPlatformJobsCount: number;
  perPlatformMaxJobs: number;
}

const FATAL_DEVICE_ERRORS = new Set([
  "no_active_phone_device",
  "screen_recording_denied",
  "accessibility_denied",
  "path_outside_sandbox",
  "helper_unavailable",
  "window_not_found",
  "mirror_app_not_running",
  "driver_closed",
]);

function isFatalDeviceError(errorCode: string): boolean {
  const lower = errorCode.trim().toLowerCase();
  return (
    FATAL_DEVICE_ERRORS.has(lower) ||
    lower.startsWith("shareable_content_") ||
    lower.startsWith("screenshot_failed")
  );
}

function describeCollectorError(errorCode: string): string {
  const trimmed = errorCode.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "path_outside_sandbox") {
    return "本地视觉辅助进程临时截图路径校验失败（path_outside_sandbox），请重试或重启 Agent 服务";
  }
  if (lower === "no_active_phone_device") {
    return "未检测到可用的手机镜像或 Android 设备（no_active_phone_device）";
  }
  if (lower === "window_not_found" || lower === "mirror_app_not_running") {
    return `未找到系统「iPhone 镜像」窗口（${trimmed}）`;
  }
  if (lower === "screen_recording_denied") {
    return "缺少 macOS「屏幕录制」权限（screen_recording_denied）";
  }
  if (lower === "accessibility_denied") {
    return "缺少 macOS「辅助功能」权限（accessibility_denied）";
  }
  return `采集异常：${trimmed}`;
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
      return /iphone|镜像/iu.test(gate.matchedText)
        ? "iPhone 镜像连接已暂停，请保持 iPhone 锁定，恢复连接后继续本轮任务。"
        : "请解锁原设备并恢复连接后继续本轮任务。";
    case "confirm_action":
      return `已拦截敏感写入动作（${gate.matchedText}），职位采集保持严格只读。`;
  }
}

function cloneSessionState(state: PhoneCollectSessionState): PhoneCollectSessionState {
  return {
    ...state,
    ...(state.targetPlatforms ? { targetPlatforms: [...state.targetPlatforms] } : {}),
    ...(state.completedPlatforms ? { completedPlatforms: [...state.completedPlatforms] } : {}),
    ...(state.skippedPlatforms
      ? { skippedPlatforms: state.skippedPlatforms.map((item) => ({ ...item })) }
      : {}),
    ...(state.recalledEpisodes ? { recalledEpisodes: state.recalledEpisodes.map(item => ({ ...item })) } : {}),
    jobs: state.jobs.map(cloneJob),
    ...(state.reviewedJobs ? { reviewedJobs: state.reviewedJobs.map(cloneJob) } : {}),
    humanGate: state.humanGate ? { ...state.humanGate } : null,
    trace: state.trace.map((entry) => ({ ...entry })),
  };
}

function cloneJob(job: PhoneCollectedJob): PhoneCollectedJob {
  return {
    ...job,
    tags: [...job.tags],
    ...(job.tapCenter ? { tapCenter: [...job.tapCenter] } : {}),
    ...(job.bbox ? { bbox: [...job.bbox] } : {}),
    ...(job.review ? { review: { ...job.review, criteria: job.review.criteria.map(item => ({ ...item })) } } : {}),
  };
}

function detailBelongsToCard(card: PhoneCollectedJob, observation: PhoneObserveResult, visibleCards: PhoneCollectedJob[]): boolean {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s/gu, "").toLowerCase();
  const title = normalize(card.title);
  const company = normalize(card.company);
  // Two offices of the same employer can advertise a role under the exact same name.
  const ambiguous = visibleCards.some(item => item.id !== card.id && normalize(item.title) === title && normalize(item.company) === company);
  const location = normalize(card.locationText ?? "");
  return Boolean(title && company &&
    (!ambiguous || (location && observation.blocks.some(block => normalize(block.text).includes(location)))) &&
    observation.blocks.some(block => block.center[1] <= 0.42 && normalize(block.text) === title) &&
    observation.blocks.some(block => normalize(block.text).includes(company)));
}

export function createPhoneJobCollector(deps: PhoneCollectorDeps): PhoneJobCollector {
  const { visionBridge } = deps;
  const driver = guardDiscoveryAdapter(deps.driver);
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const readingDelayMs = deps.readingDelayMs ?? (() => randomInt(320, 581));
  const stabilityPollDelayMs = deps.stabilityPollDelayMs ?? 180;
  const detailSettleDelayMs = deps.detailSettleDelayMs ?? 360;
  const now = deps.now ?? (() => new Date());
  const reconnectContext = createNavigatorContext({ driver, sleep, now });
  const navigator =
    deps.navigator ??
    createPhoneNavigator({
      driver: deps.driver,
      ...(deps.visionAdvisor ? { visionAdvisor: deps.visionAdvisor } : {}),
      sleep,
      now,
      settleMs: detailSettleDelayMs > 0 ? 320 : 0,
      launchSettleMs: detailSettleDelayMs > 0 ? 600 : 0,
      searchSettleMs: detailSettleDelayMs > 0 ? 600 : 0,
      reconnectSettleMs: detailSettleDelayMs > 0 ? 2200 : 0,
    });

  const ownerSessions = new Map<string, Map<string, InternalSession>>();
  let closed = false;
  const recovering = new Set<string>();

  const checkpoint = (session: InternalSession, changed: PhoneCollectedJob[] = []) => {
    const { status } = session.state;
    if (status === "completed" || status === "stopped" || status === "error") {
      delete session.visionModel;
      session.lastFramePath = undefined;
    }
    if (status === "completed" || status === "stopped") {
      session.searchQuery = undefined;
      session.triedQueries.clear();
      session.searchAdviceCalls = 0;
      session.consecutiveEmptyScrolls = 0;
      session.needsDiscovery = false;
      delete session.state.pendingDetailJobId;
      delete session.state.recoveryPending;
    }
    if (!deps.memory) return;
    try {
      session.revision = deps.memory.save(session.state, session.requester, session.revision, {
        searchQuery: session.searchQuery, triedQueries: [...session.triedQueries], searchAdviceCalls: session.searchAdviceCalls,
        lastVerifiedQuery: session.lastVerifiedQuery, recentPages: session.recentPages, budgetAdviceCalls: session.budgetAdviceCalls,
        needsDiscovery: session.needsDiscovery, consecutiveEmptyScrolls: session.consecutiveEmptyScrolls,
      }, changed);
    } catch (error) {
      session.stopRequested = true;
      if (ownerSessions.get(session.state.ownerId)?.get(session.state.sessionId) === session) {
        ownerSessions.get(session.state.ownerId)!.delete(session.state.sessionId);
      }
      throw error;
    }
  };

  function remember(map: Map<string, InternalSession>, session: InternalSession) {
    map.set(session.state.sessionId, session);
    if (map.size <= 10) return;
    const oldest = [...map.values()].filter(entry => entry !== session && entry.state.status !== "running" && !entry.autoLoopPromise)
      .sort((left, right) => left.state.startedAt.localeCompare(right.state.startedAt))[0];
    if (oldest) map.delete(oldest.state.sessionId);
  }

  const lookupSession = (ownerId: string, sessionId?: string): InternalSession | null => {
    const requester = phoneRequestScope.getStore()?.owner;
    const map = ownerSessions.get(ownerId) ?? new Map<string, InternalSession>();
    const visible = (entry?: InternalSession) => entry && (!requester || entry.requester === requester);
    const cached = (id: string) => {
      const candidate = map.get(id);
      if (!candidate || !visible(candidate)) return null;
      if (!deps.memory || deps.memory.revision(ownerId, candidate.requester, id) === candidate.revision) return candidate;
      candidate.stopRequested = true;
      map.delete(id);
      return null;
    };
    if (sessionId) {
      const candidate = cached(sessionId);
      if (candidate) return candidate;
    }
    if (!sessionId) {
      const active = [...map.values()].find(entry => visible(entry) && entry.state.status === "running");
      if (active) {
        const current = cached(active.state.sessionId);
        if (current) return current;
      }
    }
    if (!sessionId && map.size && !deps.memory) return [...map.values()].reverse().find(visible) ?? null;
    // The latest durable run is ordered by creation, even if an old receipt was just looked up.
    if (!sessionId && !requester && map.size) return [...map.values()].reverse().find(visible) ?? null;
    const id = sessionId ?? deps.memory?.latestId(ownerId, requester);
    if (!id) return null;
    const candidate = cached(id);
    if (candidate) return candidate;
    const saved = deps.memory?.load(ownerId, requester, id);
    if (!saved) return null;
    const { state, cursor, revision } = saved;
    if (state.status === "running" || state.status === "paused_for_human" || state.status === "error") {
      state.recoveryPending = true;
      state.status = "paused_for_human";
      state.phase = "paused_for_human";
      state.pauseMessage = "已恢复上次采集记录。请确认连接的是上次使用的手机，并打开原 App 的职位列表；点击继续即确认设备，将先核对当前画面。";
    }
    const recovered: InternalSession = {
      revision, state, requester,
      reviewedById: new Map(state.reviewedJobs.map(job => [job.id, job])),
      lastFramePath: undefined, consecutiveEmptyScrolls: cursor?.consecutiveEmptyScrolls ?? 0,
      reconnectPolls: 0, navigationRetries: 0, navigationReady: false, searchApplied: !state.keyword,
      searchQuery: cursor?.searchQuery ?? state.keyword, triedQueries: new Set(cursor?.triedQueries),
      lastVerifiedQuery: cursor?.lastVerifiedQuery, recentPages: cursor?.recentPages?.slice(-SEARCH_WINDOW) ?? [],
      budgetAdviceCalls: cursor?.budgetAdviceCalls ?? 0,
      searchAdviceCalls: cursor?.searchAdviceCalls ?? 0, stopRequested: false, resumeGeneration: 0, stepChain: Promise.resolve(),
      autoLoopPromise: null, allApps: !!state.allApps, needsDiscovery: !!cursor?.needsDiscovery,
      platformQueue: state.targetPlatforms ?? [state.platform], currentPlatformIndex: state.currentPlatformIndex ?? 0,
      currentPlatformJobsCount: state.jobs.filter(job => job.platform === state.platform).length,
      perPlatformMaxJobs: state.perPlatformMaxJobs ?? state.maxJobs,
    };
    remember(map, recovered);
    ownerSessions.set(ownerId, map);
    return recovered;
  };

  function serialize<T>(session: InternalSession, fn: () => T | Promise<T>): Promise<T> {
    const next = session.stepChain.then(() => {
      assertCurrent(session);
      return fn();
    });
    session.stepChain = next.then(() => {}, () => {});
    return next;
  }

  function assertCurrent(session: InternalSession) {
    if (deps.memory && deps.memory.revision(session.state.ownerId, session.requester, session.state.sessionId) !== session.revision) {
      session.stopRequested = true;
      throw new PhoneUseError("collection_checkpoint_conflict", 409);
    }
  }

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
    const waiting = gate.reason === "device_locked" && session.state.deviceType === "ios-continuity" &&
      session.state.autoRun && session.autoLoopPromise !== null && !session.state.recoveryPending &&
      session.reconnectPolls < MAX_RECONNECT_POLLS;
    session.state.status = waiting ? "running" : "paused_for_human";
    session.state.phase = "paused_for_human";
    session.state.screenState = gate.reason === "device_locked" ? "device_locked" : "human_gate";
    session.state.humanGate = { ...gate };
    session.state.pauseReason = gate.reason;
    session.state.pauseMessage = waiting
      ? "正在等待 iPhone 锁定并恢复镜像，已保留本轮结果。" : formatHumanGateMessage(gate);
    session.state.updatedAt = ts;
    appendTrace(
      session,
      "paused_for_human",
      `human_gate_${gate.reason}`,
      `已暂停等待人工处理（${gate.matchedText}）`,
      false,
    );
  };

  const waitForMirror = async (session: InternalSession) => {
    const { state } = session;
    // Poll the pinned mirror only while this original task still owns the device.
    // An explicit pause, cancellation or restart must require a deliberate resume.
    for (let interval = 0; interval < 6; interval++) {
      await sleep(250);
      if (closed || session.stopRequested) return;
    }
    await authorizePhoneOperation();
    session.reconnectPolls++;
    const observation = await driver.observe({ platform: state.platform, deviceType: state.deviceType });
    const trace: PhoneActionTraceEntry[] = [];
    // Probe passively on most polls. Only the explicit Apple reconnect
    // button is eligible for the two automatic connection attempts.
    const view = session.reconnectPolls === 1 || session.reconnectPolls === 5
      ? await tryReconnectContinuityIfEnded(reconnectContext, observation, state.platform, "ios-continuity", state.serial, trace)
      : observation;
    appendExternalTrace(session, trace);
    if (session.stopRequested || closed) return;
    const page = classifyScreenState(view.blocks, state.platform, view.cards.length);
    const gate = view.humanGate ?? page.humanGate;
    if (gate && gate.reason !== "device_locked") {
      pauseSessionForHuman(session, gate);
      return;
    }
    if (view.ok && !gate && page.state !== "unknown" && (!view.deviceType || view.deviceType === state.deviceType)) {
      state.humanGate = null;
      delete state.pauseReason;
      delete state.pauseMessage;
      state.screenState = page.state;
      state.phase = state.autoNavigate ? "launching_app" : "collecting";
      session.searchApplied = !state.keyword;
      session.navigationReady = !state.autoNavigate;
      session.lastFramePath = undefined;
      appendTrace(session, state.phase, "mirror_reconnected", "镜像已恢复，正在重新核对原任务页面", true);
    } else if (session.reconnectPolls >= MAX_RECONNECT_POLLS) {
      state.status = "paused_for_human";
      state.pauseMessage = "未能自动恢复镜像，请锁定 iPhone，确认连接后继续本轮任务。";
      appendTrace(session, "paused_for_human", "mirror_reconnect_timeout", state.pauseMessage, false);
    }
    state.updatedAt = now().toISOString();
  };

  const failSession = (
    session: InternalSession,
    errorCode: string,
    humanMessage?: string,
  ): void => {
    const ts = now().toISOString();
    const resolvedMessage = humanMessage ?? describeCollectorError(errorCode);
    session.state.status = "error";
    session.state.phase = "error";
    session.state.lastError = errorCode;
    session.state.pauseMessage = resolvedMessage;
    session.state.updatedAt = ts;
    session.state.finishedAt = ts;
    appendTrace(session, "error", errorCode, resolvedMessage, false);
  };

  /**
   * For `allApps` mode, marks the current platform finished/skipped and advances
   * to the next queued platform, or completes/fails the session when the queue ends.
   * Returns `true` if another platform will execute on the next step.
   */
  const advanceToNextPlatform = (
    session: InternalSession,
    outcome: { status: "completed" } | { status: "skipped"; reason: string },
  ): boolean => {
    const currentPlat = session.state.platform;
    if (outcome.status === "completed") {
      if (!session.state.completedPlatforms) session.state.completedPlatforms = [];
      if (!session.state.completedPlatforms.includes(currentPlat)) {
        session.state.completedPlatforms.push(currentPlat);
      }
    } else {
      if (!session.state.skippedPlatforms) session.state.skippedPlatforms = [];
      session.state.skippedPlatforms.push({ platform: currentPlat, reason: outcome.reason });
      appendTrace(
        session,
        "navigating_tab",
        "skip_platform",
        `跳过 ${session.state.platformName}（${outcome.reason}），继续切换下一个 App`,
        false,
      );
    }

    const totalReached = session.state.jobs.length >= session.state.maxJobs;
    const nextIdx = session.currentPlatformIndex + 1;
    const hasNext = !totalReached && nextIdx < session.platformQueue.length;

    if (!hasNext) {
      const completedCount = session.state.completedPlatforms?.length ?? 0;
      const skippedCount = session.state.skippedPlatforms?.length ?? 0;
      if (session.state.jobs.length === 0 && completedCount === 0 && skippedCount > 0) {
        failSession(
          session,
          "all_apps_failed",
          `所有已选招聘 App 均未采集到职位（共跳过 ${skippedCount} 个 App：${session.state.skippedPlatforms!.map((s) => `${PHONE_PLATFORM_NAMES[s.platform]}:${s.reason}`).join("；")}）`,
        );
        return false;
      }
      const ts = now().toISOString();
      session.state.status = "completed";
      session.state.phase = "completed";
      session.state.updatedAt = ts;
      session.state.finishedAt = ts;
      appendTrace(
        session,
        "completed",
        "all_apps_completed",
        `全 App 自动采集完成：共采集 ${session.state.jobs.length} 条职位（完成 ${completedCount} 个 App${skippedCount > 0 ? `，跳过 ${skippedCount} 个` : ""}）`,
        true,
      );
      return false;
    }

    const nextPlatform = session.platformQueue[nextIdx]!;
    const remainingApps = session.platformQueue.length - nextIdx;
    const remainingBudget = Math.max(1, session.state.maxJobs - session.state.jobs.length);
    const nextQuota = Math.max(1, Math.ceil(remainingBudget / remainingApps));

    session.currentPlatformIndex = nextIdx;
    session.state.currentPlatformIndex = nextIdx;
    session.state.platform = nextPlatform;
    session.state.platformName = PHONE_PLATFORM_NAMES[nextPlatform];
    session.currentPlatformJobsCount = 0;
    session.perPlatformMaxJobs = nextQuota;
    session.state.perPlatformMaxJobs = nextQuota;
    session.navigationRetries = 0;
    session.navigationReady = false;
    session.searchApplied = !session.state.keyword;
    session.searchQuery = initialPhoneSearchQuery(session.state.keyword, session.state.preferredStack);
    session.lastVerifiedQuery = undefined;
    session.recentPages = [];
    session.budgetAdviceCalls = 0;
    session.triedQueries.clear();
    session.searchAdviceCalls = 0;
    session.state.scrollCount = 0;
    session.state.consecutiveBottomCount = 0;
    session.consecutiveEmptyScrolls = 0;
    session.state.phase = "launching_app";
    session.state.updatedAt = now().toISOString();

    appendTrace(
      session,
      "launching_app",
      "switch_next_platform",
      `切换至第 ${nextIdx + 1}/${session.platformQueue.length} 个 App：${PHONE_PLATFORM_NAMES[nextPlatform]}`,
      true,
    );
    return true;
  };

  const handlePlatformFailure = (
    session: InternalSession,
    errorCode: string,
    humanMessage?: string,
  ): void => {
    if (session.stopRequested || closed) return;
    // Controls that move or lose focus invalidate navigation, not the user's search.
    if (session.state.autoNavigate && RETRYABLE_NAVIGATION_ERRORS.has(errorCode)) {
      session.navigationReady = false;
      session.searchApplied = !session.searchQuery;
      session.lastFramePath = undefined;
      if (session.navigationRetries < MAX_NAVIGATION_RETRIES) {
        session.navigationRetries++;
        session.state.phase = "launching_app";
        appendTrace(session, "launching_app", "retry_navigation",
          `正在重新确认 ${session.state.platformName} 页面（${session.navigationRetries}/${MAX_NAVIGATION_RETRIES}）`, false);
        return;
      }
      if (!session.allApps) {
        session.state.status = "paused_for_human";
        session.state.phase = "paused_for_human";
        session.state.lastError = errorCode;
        session.state.updatedAt = now().toISOString();
        const reason = humanMessage ?? "未能确认最新职位页面。";
        session.state.pauseMessage = `${reason} 已重试 ${MAX_NAVIGATION_RETRIES} 次，请确认手机页面后继续本轮任务。`;
        appendTrace(session, "paused_for_human", errorCode, session.state.pauseMessage, false);
        return;
      }
    }
    if (session.allApps && !isFatalDeviceError(errorCode)) {
      advanceToNextPlatform(session, { status: "skipped", reason: humanMessage ?? errorCode });
      return;
    }
    failSession(session, errorCode, humanMessage);
  };

  const stopSessionState = (session: InternalSession): void => {
    const ts = now().toISOString();
    session.state.status = "stopped";
    session.state.phase = "stopped";
    session.state.finishedAt = ts;
    session.state.updatedAt = ts;
    appendTrace(session, "stopped", "session_stopped", "采集会话已停止", true);
  };

  const scheduleSearch = (session: InternalSession, next: string): void => {
    session.searchQuery = next;
    session.searchApplied = false;
    session.navigationReady = false;
    session.navigationRetries = 0;
    session.recentPages = [];
    session.consecutiveEmptyScrolls = 0;
    session.state.consecutiveBottomCount = 0;
    session.state.phase = "searching";
    session.state.updatedAt = now().toISOString();
    appendTrace(session, "searching", "refine_job_search", `改用「${next}」找候选，结果仍按原目标核对`, true);
  };

  const tryOriginalQuery = (session: InternalSession): boolean => {
    const { autoNavigate, preferredStack, keyword } = session.state;
    if (!autoNavigate || !preferredStack || !keyword || session.stopRequested || closed ||
        session.searchQuery === keyword || session.triedQueries.has(keyword)) return false;
    scheduleSearch(session, keyword);
    return true;
  };

  // Only a verified target editor with an unrepresentable query permits a
  // substitution. Never reinterpret a missing app, permission or human gate.
  const recoverSearchInput = (session: InternalSession): void => {
    const { state, lastVerifiedQuery } = session;
    const alternatives = phoneSearchQueries(state.keyword ?? "").filter(query => !session.triedQueries.has(query));
    const fallback = lastVerifiedQuery !== session.searchQuery ? lastVerifiedQuery : undefined;
    const next = alternatives.find(query => /^[a-z0-9+#]+$/iu.test(query)) ?? fallback ?? alternatives[0];
    if (next && state.scrollCount < state.maxScrolls) {
      appendTrace(session, "searching", "search_input_recovery",
        "输入法改写了检索词，已跳过未核对的输入，改用同一目标下的备选词。", true);
      scheduleSearch(session, next);
      return;
    }
    state.status = "paused_for_human";
    state.phase = "paused_for_human";
    state.lastError = "search_input_unrepresentable";
    state.updatedAt = now().toISOString();
    state.pauseMessage = `无法准确输入「${session.searchQuery}」。请打开该词的职位结果页，再继续本轮查岗。`;
    appendTrace(session, state.phase, state.lastError, state.pauseMessage, false);
  };

  const refineSearch = async (
    session: InternalSession, cards: readonly PhoneCollectedJob[], force: boolean,
  ): Promise<boolean> => {
    const { keyword, platform, city } = session.state;
    const query = session.searchQuery;
    if (!keyword || !query || session.stopRequested || closed) return false;
    if (tryOriginalQuery(session)) return true;
    const alternatives = phoneSearchQueries(keyword).filter((item) => !session.triedQueries.has(item));
    if (!alternatives.length) return false;
    let suggested: string | undefined;
    if (deps.visionAdvisor?.chooseJobSearchAction && session.searchAdviceCalls < 3) {
      session.searchAdviceCalls += 1;
      checkpoint(session);
      const advice = await deps.visionAdvisor.chooseJobSearchAction({
        platform, keyword, city, query, alternatives,
        minMonthlyCny: session.state.minMonthlyCny, remainingJobs: session.state.maxJobs - session.state.jobs.length,
        matchedCount: session.currentPlatformJobsCount,
        cards: cards.map((card) => ({ title: card.title, location: card.locationText })),
      });
      if (session.stopRequested || closed) return false;
      if (advice) {
        suggested = alternatives.find((item) => item === advice.query);
        appendTrace(
          session, "searching", "agent_search_decision",
          suggested
            ? `${advice.modelName} 根据当前结果选择重新搜索「${suggested}」`
            : `${advice.modelName} 建议继续查看当前搜索结果`,
          true,
        );
      }
    }
    const lowYield = session.recentPages.length === SEARCH_WINDOW &&
      session.recentPages.every(page => !page.matched && !page.pending);
    const next = suggested ?? (force || lowYield ? alternatives[0] : undefined);
    if (!next) return false;
    scheduleSearch(session, next);
    return true;
  };

  const extendSearch = async (session: InternalSession): Promise<boolean> => {
    const { state, searchQuery } = session;
    if (!state.adaptiveScrollLimit || !state.keyword || !searchQuery || !state.autoRun || !state.autoNavigate || session.allApps) return false;
    const budget = nextSearchBudget(session.recentPages, state.maxJobs - state.jobs.length, state.scrollCount, state.adaptiveScrollLimit);
    if (!budget || session.consecutiveEmptyScrolls >= 2) return false;
    let grant = budget.recommended;
    let source = "按近期核验结果";
    if (deps.visionAdvisor?.chooseJobSearchAction && session.budgetAdviceCalls < 3) {
      session.budgetAdviceCalls++;
      checkpoint(session);
      const advice = await deps.visionAdvisor.chooseJobSearchAction({
        platform: state.platform, keyword: state.keyword, city: state.city, minMonthlyCny: state.minMonthlyCny,
        query: searchQuery, alternatives: [], matchedCount: state.jobs.length, cards: [], budget,
      });
      if (closed || session.stopRequested) return false;
      const suggested = advice?.additionalScrolls;
      if (advice && suggested !== undefined && Number.isInteger(suggested) &&
          suggested >= (budget.canFinish ? 0 : 1) && suggested <= budget.maximum) {
        grant = suggested;
        source = advice.modelName;
      }
    }
    const summary = `近 ${budget.pages} 屏新增 ${budget.recent.fresh} 条，符合 ${budget.recent.matched} 条，目标还差 ${budget.remainingJobs} 条`;
    if (!grant) {
      appendTrace(session, "collecting", "agent_search_finish", `${summary}。${source} 建议结束本轮。`, true);
      return false;
    }
    state.maxScrolls = state.scrollCount + grant;
    session.recentPages = [];
    appendTrace(session, "collecting", "agent_search_extend",
      `${summary}。${source} 继续翻 ${grant} 次，本阶段最多翻页 ${state.maxScrolls} 次。`, true);
    return true;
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
        handlePlatformFailure(session, obs.error ?? "observe_failed");
        return null;
      }
      if (obs.imagePath) session.lastFramePath = obs.imagePath;
      if (obs.sha256) session.state.lastScreenshotHash = obs.sha256;
      if (obs.humanGate) {
        pauseSessionForHuman(session, obs.humanGate);
        return null;
      }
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
        handlePlatformFailure(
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
        handlePlatformFailure(session, launchRes.error ?? "launch_failed", launchRes.message);
        return { ready: false };
      }

      mutatedScreen = true;
      if (session.stopRequested || closed) {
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
      const back = await driver.key({ key: "back", deviceType, serial });
      appendTrace(session, "navigating_tab", "exit_detail", "在职位详情页执行返回", back.ok);
      mutatedScreen = true;
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
      if (current.cls.state === "target_app_job_detail") {
        const backTap = await driver.tap({ x: 0.065, y: 0.072, deviceType, serial });
        appendTrace(session, "navigating_tab", "tap_top_left_back", "侧滑未退出详情页，补点左上角返回按钮", backTap.ok);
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
    if (current.cls.state === "target_app_wrong_tab" && current.cls.jobTabTarget) {
      session.state.phase = "navigating_tab";
      session.state.updatedAt = now().toISOString();
      const tabCenter = current.cls.jobTabTarget.center;
      const tabLabel = current.cls.jobTabTarget.text;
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
    const query = session.searchQuery;
    if (query && !session.searchApplied) {
      session.state.phase = "searching";
      session.triedQueries.add(query);
      session.state.updatedAt = now().toISOString();
      const searchRes = await navigator.searchJobs({
        platform,
        keyword: query,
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
      if (!searchRes.ok || searchRes.screenState !== "target_app_job_list") {
        const error = searchRes.error ?? "search_not_verified";
        if (session.stopRequested || closed) return { ready: false };
        if (error === "search_input_unrepresentable" && searchRes.screenState === "target_app_search_input") {
          recoverSearchInput(session);
        } else {
          handlePlatformFailure(session, error, searchRes.message);
        }
        return { ready: false };
      }
      session.searchApplied = true;
      session.lastVerifiedQuery = query;
      if (searchRes.appliedSearchText) session.triedQueries.add(searchRes.appliedSearchText);
      if (session.stopRequested || closed) {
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
      current.cls.detectedPlatform === platform &&
      (current.cls.state === "target_app_job_detail" || current.cls.state === "target_app_wrong_tab") &&
      deps.visionAdvisor &&
      current.obs.imagePath
    ) {
      const diag = await deps.visionAdvisor.diagnoseStuckScreen({
        imagePath: current.obs.imagePath,
        blocks: current.obs.blocks,
        platform,
        goal: "reach_job_list",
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
      const previousPage = current.cls.state;
      current = await observeAndClassify();
      if (!current) return { ready: false };
      if (current.cls.humanGate) {
        pauseSessionForHuman(session, current.cls.humanGate);
        return { ready: false };
      }
      if (current.cls.state === previousPage && current.cls.detectedPlatform === platform) {
        let action;
        if (diag.action.kind === "tap" && matchesNavigationControl(current.cls, diag.action)) {
          action = await driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
        } else if (diag.action.kind === "back" && previousPage === "target_app_job_detail") {
          action = await driver.key({ key: "back", deviceType, serial });
        }
        if (action) {
          appendTrace(session, "navigating_tab", "vlm_self_heal", diag.action.reason, action.ok);
          if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
          current = await observeAndClassify();
          if (!current) return { ready: false };
          if (current.cls.humanGate) {
            pauseSessionForHuman(session, current.cls.humanGate);
            return { ready: false };
          }
        }
      }
    }

    // Mandatory Target-App Job-List Gate before allowing collection to proceed
    if (current.cls.detectedPlatform !== platform || current.cls.state !== "target_app_job_list") {
      handlePlatformFailure(
        session,
        "target_app_not_foreground",
        `未能进入 ${session.state.platformName} 职位列表页（当前画面：${current.cls.state}）。`,
      );
      return { ready: false };
    }

    session.navigationReady = true;
    return {
      ready: true,
      reusableObs: current.obs,
    };
  };

  const inspectCard = async (session: InternalSession, card: PhoneCollectedJob, visibleCards: PhoneCollectedJob[]): Promise<{
    job: PhoneCollectedJob;
    list?: PhoneObserveResult;
    gate?: PhoneHumanGate;
    error?: string;
  }> => {
    const { platform, deviceType, serial } = session.state;
    const device = { deviceType, serial };
    const observe = async () => {
      await sleep(detailSettleDelayMs);
      await waitForFrameStability(session, 2);
      return driver.observe({ ...device, platform });
    };
    const classify = (obs: PhoneObserveResult) => classifyScreenState(obs.blocks, platform, obs.cards.length);
    let job = card;
    if (!card.tapCenter || isForbiddenWriteActionText(card.title).blocked) return { job };
    session.state.phase = "enriching_detail";
    session.state.pendingDetailJobId = card.id;
    checkpoint(session);
    const tapped = await driver.tap({ ...device, x: card.tapCenter[0], y: card.tapCenter[1] });
    if (!tapped.ok) return { job, error: tapped.error ?? "card_tap_unconfirmed" };
    const detail = await observe();
    if (!detail.ok) return { job, error: detail.error ?? "detail_observe_failed" };
    if (session.stopRequested || closed) return { job };
    const detailPage = classify(detail);
    session.state.screenState = detailPage.state;
    const gate = detail.humanGate ?? detailPage.humanGate;
    if (gate) return { job, gate };
    if (detailPage.state === "target_app_job_list") return { job, list: detail };
    if (detailPage.state !== "target_app_job_detail") return { job, error: "detail_page_unconfirmed" };

    if (detailBelongsToCard(card, detail, visibleCards)) {
      const jdText = extractJobDetailText(platform, detail.blocks);
      if (jdText) job = { ...card, jdText, listScreenshotHash: card.screenshotHash, screenshotHash: detail.sha256 || card.screenshotHash };
    } else {
      appendTrace(session, "enriching_detail", "detail_identity_unconfirmed",
        `「${card.title}」的详情页未能同时核对职位名称和公司，仅保留列表证据`, false);
    }
    if (detail.imagePath) session.lastFramePath = detail.imagePath;
    await driver.key({ ...device, key: "back" });
    let list = await observe();
    if (!list.ok) return { job, error: list.error ?? "detail_return_unconfirmed" };
    if (session.stopRequested || closed) return { job };
    let page = classify(list);
    session.state.screenState = page.state;
    const backGate = list.humanGate ?? page.humanGate;
    if (backGate) return { job, gate: backGate };
    if (page.state === "target_app_job_detail") {
      const tap = await driver.tap({ ...device, x: 0.065, y: 0.072 });
      if (!tap.ok) return { job, error: "detail_return_unconfirmed" };
      list = await observe();
      if (!list.ok) return { job, error: list.error ?? "detail_return_unconfirmed" };
      page = classify(list);
      const returnGate = list.humanGate ?? page.humanGate;
      if (returnGate) return { job, gate: returnGate };
      appendTrace(session, "enriching_detail", "detail_back_chevron_fallback",
        page.state === "target_app_job_list" ? "已确认返回职位列表" : "已点击返回，仍未确认职位列表",
        page.state === "target_app_job_list");
    }
    session.state.screenState = page.state;
    if (page.state !== "target_app_job_list" || page.detectedPlatform !== platform) return { job, error: "detail_return_unconfirmed" };
    return { job, list };
  };

  const recordReviewedJob = (session: InternalSession, card: PhoneCollectedJob): boolean => {
    const review = assessPhoneJobTarget(card, session.state.keyword, session.state.city, session.state.minMonthlyCny);
    const previous = session.reviewedById.get(card.id);
    if (previous?.review?.userExcluded) {
      review.status = "excluded";
      review.userExcluded = true;
    }
    const job = { ...card, review };
    session.reviewedById.set(card.id, job);
    session.state.updatedAt = now().toISOString();
    if (previous) {
      const { state } = session;
      state.reviewedJobs[state.reviewedJobs.indexOf(previous)] = job;
      state.jobs = state.reviewedJobs.filter(item => item.review?.status === "matched");
      session.currentPlatformJobsCount = state.jobs.filter(item => item.platform === state.platform).length;
      return review.status === "matched" && previous.review?.status !== "matched";
    }
    session.state.reviewedJobs.push(job);
    if (review.status !== "matched") return false;
    session.state.jobs.push(job);
    session.currentPlatformJobsCount++;
    return true;
  };

  const completeTarget = (session: InternalSession): void => {
    if (session.allApps) {
      advanceToNextPlatform(session, { status: "completed" });
      return;
    }
    const ts = now().toISOString();
    session.state.status = "completed";
    session.state.phase = "completed";
    session.state.updatedAt = ts;
    session.state.finishedAt = ts;
    appendTrace(session, "completed", "target_jobs_reached",
      `已采集 ${session.state.jobs.length}/${session.state.maxJobs} 条职位，采集完成`, true);
  };

  const discoverCollectionTargets = async (session: InternalSession): Promise<boolean> => {
    if (session.allApps && session.needsDiscovery) {
      session.state.phase = "discovering";
      session.state.updatedAt = now().toISOString();
      const disc = await navigator.discoverApps({
        strategy: "auto",
        deviceType: session.state.deviceType,
        serial: session.state.serial,
        visionModel: session.visionModel,
      });
      if (closed || session.stopRequested) return false;
      appendExternalTrace(session, disc.trace);
      session.state.screenState = disc.screenState;
      if (disc.humanGate) {
        pauseSessionForHuman(session, disc.humanGate);
        return false;
      }
      const installed = disc.apps.filter((a) => a.installState === "installed").map((a) => a.platform);
      if (installed.length === 0) {
        if (!disc.ok) {
          failSession(session, disc.error ?? "discover_failed");
        } else {
          failSession(
            session,
            "no_installed_job_apps",
            "未在手机上检测到已安装的招聘 App，请先点「扫描手机 App」或解锁手机桌面后重试。",
          );
        }
        return false;
      }
      const preferred = session.state.platform;
      const ordered = installed.includes(preferred)
        ? [preferred, ...installed.filter((p) => p !== preferred)]
        : installed;
      const quota = Math.max(5, Math.ceil(session.state.maxJobs / ordered.length));
      session.platformQueue = ordered;
      session.currentPlatformIndex = 0;
      session.currentPlatformJobsCount = 0;
      session.perPlatformMaxJobs = quota;
      session.needsDiscovery = false;
      session.state.targetPlatforms = [...ordered];
      session.state.currentPlatformIndex = 0;
      session.state.perPlatformMaxJobs = quota;
      session.state.platform = ordered[0]!;
      session.state.platformName = PHONE_PLATFORM_NAMES[ordered[0]!];
      session.state.phase = "launching_app";
      session.navigationReady = false;
      session.searchApplied = !session.state.keyword;
      appendTrace(
        session,
        "launching_app",
        "all_apps_queue_ready",
        `已识别 ${ordered.length} 个已装 App，按顺序采集：${ordered.map((p) => PHONE_PLATFORM_NAMES[p]).join(" → ")}`,
        true,
      );
    }
    return true;
  };

  const observeCollectionFrame = async (session: InternalSession): Promise<PhoneObserveResult | undefined> => {
    let obs: PhoneObserveResult | undefined;

    // Autonomous pre-collection navigation (launch -> dismiss popup -> switch tab -> search)
    if (session.state.autoNavigate && !session.navigationReady) {
      if (session.navigationRetries > 0 && detailSettleDelayMs > 0) {
        await sleep(detailSettleDelayMs * session.navigationRetries);
      }
      const navResult = await ensureAutonomousNavigation(session);
      if (!navResult.ready) {
        return;
      }
      obs = navResult.reusableObs;
    }

    if (session.stopRequested || closed) {
      return;
    }

    session.state.phase = "collecting";
    session.state.updatedAt = now().toISOString();

    // Wait for frame stability on initial observation; skip redundant stability polls on subsequent list scrolls
    //    because readingDelayMs + checkScrollDelta already settled the post-scroll frame.
    if (!obs) {
      if (session.state.scrollCount === 0) {
        await waitForFrameStability(session, 3);
        if (session.stopRequested || closed) {
          return;
        }
      }

      // Observe current screen (Apple Vision OCR + OpenCV / TS card segmentation)
      obs = await driver.observe({
        platform: session.state.platform,
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
    }

    if (session.stopRequested || closed) return;
    return obs;
  };

  // Every observation, including fallback navigation, must pass the same
  // device and classifier gates before another action or a card write.
  const checkCollectionFrame = (session: InternalSession, obs: PhoneObserveResult) => {
    if (closed || session.stopRequested) return;
    const cls = classifyScreenState(obs.blocks, session.state.platform, obs.cards.length);
    const gate = obs.humanGate ?? cls.humanGate;
    if (gate) {
      pauseSessionForHuman(session, gate);
      return;
    }
    if (!obs.ok) {
      handlePlatformFailure(session, obs.error ?? "observe_failed");
      return;
    }
    session.state.screenState = cls.state;
    if (obs.imagePath) session.lastFramePath = obs.imagePath;
    if (obs.sha256) session.state.lastScreenshotHash = obs.sha256;
    return cls;
  };

  const verifyCollectionList = async (session: InternalSession, obs: PhoneObserveResult): Promise<PhoneObserveResult | undefined> => {
    // Auto-dismiss unexpected benign popup mid-collection if autoNavigate is enabled
    let cls = checkCollectionFrame(session, obs);
    if (!cls) return;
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
      cls = checkCollectionFrame(session, obs);
      if (!cls) return;
      session.state.phase = "collecting";
    }

    // Mid-collection recovery if an accidental tap / splash drifted onto job detail or wrong tab when autoNavigate is enabled
    if (
      session.state.autoNavigate &&
      (cls.state === "target_app_job_detail" || (cls.state === "target_app_wrong_tab" && cls.jobTabTarget))
    ) {
      if (cls.state === "target_app_job_detail") {
        await driver.key({
          key: "back",
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        appendTrace(session, "navigating_tab", "recover_from_detail", "采集途中误入详情页，自动返回列表", true);
      } else {
        const tabCenter = cls.jobTabTarget!.center;
        await driver.tap({
          x: tabCenter[0],
          y: tabCenter[1],
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        appendTrace(session, "navigating_tab", "recover_wrong_tab", "采集途中偏离职位页，自动切回职位标签", true);
      }
      if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
      obs = await driver.observe({ platform: session.state.platform, deviceType: session.state.deviceType, serial: session.state.serial });
      cls = checkCollectionFrame(session, obs);
      if (!cls) return;
      if (cls.state === "target_app_job_detail") {
        await driver.tap({
          x: 0.065,
          y: 0.072,
          deviceType: session.state.deviceType,
          serial: session.state.serial,
        });
        if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
        obs = await driver.observe({ platform: session.state.platform, deviceType: session.state.deviceType, serial: session.state.serial });
        cls = checkCollectionFrame(session, obs);
        if (!cls) return;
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
      (session.state.autoNavigate && (cls.state !== "target_app_job_list" || cls.detectedPlatform !== session.state.platform))
    ) {
      handlePlatformFailure(
        session,
        "target_app_not_foreground",
        `当前画面不在 ${session.state.platformName} 职位列表。`,
      );
      return;
    }

    session.navigationRetries = 0;
    session.reconnectPolls = 0;
    return obs;
  };

  const collectVisibleJobs = async (session: InternalSession, obs: PhoneObserveResult) => {
    let newlyAddedThisStep = 0;
    const reviewedBefore = session.reviewedById.size;
    const { keyword, city } = session.state;
    let currentList = obs;
    for (const listedCard of obs.cards) {
      if (session.stopRequested || closed) return;
      // Returning from a detail view can reorder or move every visible card.
      const visible = currentList === obs ? listedCard : currentList.cards.find(item => item.id === listedCard.id);
      if (!visible) continue;
      const { kind, job: card } = reconcilePhoneJobEvidence(session.reviewedById, visible);
      if (kind === "unchanged") continue;

      if (kind === "new" && session.reviewedById.size >= MAX_REVIEWED_JOBS) {
        const ts = now().toISOString();
        session.state.status = "completed";
        session.state.phase = "completed";
        session.state.finishedAt = ts;
        session.state.updatedAt = ts;
        appendTrace(session, "completed", "review_limit_reached",
          `已核验 ${MAX_REVIEWED_JOBS} 条候选，达到本次核验上限，符合目标 ${session.state.jobs.length} 条`, true);
        return;
      }
      const initial = assessPhoneJobTarget(card, keyword, city, session.state.minMonthlyCny);
      const inspection: Awaited<ReturnType<typeof inspectCard>> = kind === "new" && session.state.openDetail && initial.status !== "excluded"
        ? await inspectCard(session, card, currentList.cards) : { job: card };
      if (session.stopRequested || closed) return;
      const added = recordReviewedJob(session, inspection.job);
      if (inspection.list) delete session.state.pendingDetailJobId;
      checkpoint(session, [session.reviewedById.get(card.id)!]);
      if (inspection.gate) {
        pauseSessionForHuman(session, inspection.gate);
        return;
      }
      if (inspection.error) {
        handlePlatformFailure(session, inspection.error, `查看「${card.title}」后未能确认职位列表，已保留本次核验结果（${inspection.error}）`);
        return;
      }
      if (inspection.list) {
        currentList = inspection.list;
        if (currentList.imagePath) session.lastFramePath = currentList.imagePath;
        if (currentList.sha256) session.state.lastScreenshotHash = currentList.sha256;
      }
      session.state.phase = "collecting";
      if (!added) continue;
      newlyAddedThisStep++;

      // Target job count reached -> complete immediately (or advance to next app in allApps mode)
      if (session.state.jobs.length >= session.state.maxJobs) {
        completeTarget(session);
        return;
      }
      if (session.allApps && session.currentPlatformJobsCount >= session.perPlatformMaxJobs) {
        appendTrace(
          session,
          "collecting",
          "platform_quota_reached",
          `${session.state.platformName} 已采够本轮配额 ${session.currentPlatformJobsCount} 条，准备切换下一平台`,
          true,
        );
        advanceToNextPlatform(session, { status: "completed" });
        return;
      }
    }
    return { currentList, reviewedBefore, newlyAddedThisStep };
  };

  type CollectedPage = NonNullable<Awaited<ReturnType<typeof collectVisibleJobs>>>;
  const reviewPageYield = async (session: InternalSession, page: CollectedPage): Promise<boolean> => {
    const { currentList: obs, reviewedBefore, newlyAddedThisStep } = page;
    if (session.state.adaptiveScrollLimit) {
      const fresh = session.state.reviewedJobs.slice(reviewedBefore);
      session.recentPages.push({
        fresh: fresh.length,
        matched: newlyAddedThisStep,
        pending: fresh.filter(job => job.review?.status === "pending").length,
      });
      if (session.recentPages.length > SEARCH_WINDOW) session.recentPages.shift();
    }
    if (newlyAddedThisStep > 0) {
      session.consecutiveEmptyScrolls = 0;
      appendTrace(
        session,
        "collecting",
        "cards_collected",
        `本屏新增 ${newlyAddedThisStep} 条符合目标的职位（累计 ${session.state.jobs.length}/${session.state.maxJobs}）`,
        true,
      );
    } else {
      // An entire new page below the salary threshold still proves that the
      // list moved. Don't abandon a working search after its first scroll.
      session.consecutiveEmptyScrolls = session.reviewedById.size > reviewedBefore
        ? 0 : session.consecutiveEmptyScrolls + 1;
      if (session.state.keyword && session.state.autoNavigate && session.state.scrollCount < session.state.maxScrolls &&
          await refineSearch(session, obs.cards, session.consecutiveEmptyScrolls >= 2)) return false;
      // If 2 consecutive steps yielded 0 new jobs, ask Multimodal Vision Model if an unlisted modal/drawer is blocking the list
      if (
        session.consecutiveEmptyScrolls === 2 && session.state.autoNavigate &&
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
          return false;
        }
        if (diag.action.kind === "tap") {
          const { deviceType, serial, platform } = session.state;
          const latest = await driver.observe({ platform, deviceType, serial });
          const page = classifyScreenState(latest.blocks, platform, latest.cards.length);
          if (latest.humanGate || page.humanGate) {
            pauseSessionForHuman(session, (latest.humanGate ?? page.humanGate)!);
          } else if (latest.ok && page.state === "benign_popup" && matchesNavigationControl(page, diag.action)) {
            const tap = await driver.tap({ x: diag.action.x, y: diag.action.y, deviceType, serial });
            appendTrace(session, "dismissing_popup", "vlm_unstuck_collect", diag.action.reason, tap.ok);
            if (detailSettleDelayMs > 0) await sleep(detailSettleDelayMs);
          }
          // Even a rejected suggestion can outlive the last screen. Observe
          // again before any swipe and preserve the no-progress budget.
          return false;
        }
      }
    }
    return true;
  };

  const canContinueScrolling = async (session: InternalSession): Promise<boolean> => {
    const { state } = session;
    const stalled = state.adaptiveScrollLimit && session.consecutiveEmptyScrolls >= SEARCH_WINDOW;
    const atLimit = state.scrollCount >= state.maxScrolls;
    if (atLimit && tryOriginalQuery(session)) return false;
    const extended = atLimit && !stalled && await extendSearch(session);
    if (closed || session.stopRequested) return false;
    if (stalled || (atLimit && !extended)) {
      if (session.allApps) {
        advanceToNextPlatform(session, { status: "completed" });
        return false;
      }
      const ts = now().toISOString();
      session.state.status = "completed";
      session.state.phase = "completed";
      session.state.updatedAt = ts;
      session.state.finishedAt = ts;
      let action = "max_scrolls_reached";
      let reason = `已达翻页上限（${state.maxScrolls}）`;
      if (stalled) {
        action = "search_stalled";
        reason = `连续 ${session.consecutiveEmptyScrolls} 屏没有新岗位`;
      } else if (state.adaptiveScrollLimit && state.scrollCount < state.adaptiveScrollLimit) {
        action = "search_low_yield";
        reason = `近期结果没有带来足够的新候选，已在翻页 ${state.scrollCount} 次后结束`;
      }
      appendTrace(session, "completed", action, `${reason}，找到 ${state.jobs.length}/${state.maxJobs} 条符合目标的职位`, true);
      return false;
    }
    return true;
  };

  const checkListBottom = async (
    session: InternalSession, obs: PhoneObserveResult, preSwipeImage: string, after: string,
  ): Promise<boolean> => {
    if (!visionBridge) return false;
    const delta = await visionBridge.checkScrollDelta(preSwipeImage, after);
    if (closed || session.stopRequested) return false;
    if (delta.ok && delta.reachedBottom) {
      session.state.consecutiveBottomCount += 1;
    } else {
      session.state.consecutiveBottomCount = 0;
    }
    if (session.state.consecutiveBottomCount >= 2) {
      if (session.state.adaptiveScrollLimit && session.state.scrollCount < session.state.maxScrolls &&
          await refineSearch(session, obs.cards, true)) return true;
      if (closed || session.stopRequested) return true;
      if (tryOriginalQuery(session)) return true;
      if (session.allApps) {
        advanceToNextPlatform(session, { status: "completed" });
        return true;
      }
      const ts = now().toISOString();
      session.state.status = "completed";
      session.state.phase = "completed";
      session.state.updatedAt = ts;
      session.state.finishedAt = ts;
      appendTrace(
        session,
        "completed",
        "reached_list_bottom",
        `列表已触底，找到 ${session.state.jobs.length}/${session.state.maxJobs} 条符合目标的职位`,
        true,
      );
      return true;
    }
    return false;
  };

  const scrollCollectionList = async (session: InternalSession, obs: PhoneObserveResult): Promise<void> => {
    const preSwipeImage = obs.imagePath;
    // Reserve the bounded attempt before sending input; a lost acknowledgement still spends one attempt.
    session.state.scrollCount += 1;
    session.state.updatedAt = now().toISOString();
    checkpoint(session);
    const swipeRes = await driver.swipe({
      from: [0.5, 0.8],
      to: [0.5, 0.2],
      durationMs: 260,
      deviceType: session.state.deviceType,
      serial: session.state.serial,
    });
    if (!swipeRes.ok) {
      handlePlatformFailure(session, swipeRes.error ?? "swipe_failed");
      return;
    }

    const waitMs = Math.max(0, readingDelayMs());
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    if (session.stopRequested || closed) {
      return;
    }

    if (visionBridge && preSwipeImage) {
      // The next verified iOS list observation already includes a fresh image.
      // Avoid launching an extra one-shot helper after every automated swipe.
      if (session.state.deviceType === "ios-continuity" && session.state.autoRun && !session.state.openDetail) {
        session.previousListImage = preSwipeImage;
        return;
      }
      const postSnap = await driver.snapshotOnly({
        deviceType: session.state.deviceType,
        serial: session.state.serial,
      });
      if (postSnap.ok && postSnap.imagePath) {
        session.lastFramePath = postSnap.imagePath;
        await checkListBottom(session, obs, preSwipeImage, postSnap.imagePath);
      }
    }
  };

  const executeSingleStep = async (session: InternalSession): Promise<void> => {
    if (closed || session.stopRequested) {
      return;
    }
    if (session.state.status !== "running") {
      return;
    }

    if (session.state.pauseReason === "device_locked") {
      await waitForMirror(session);
      return;
    }
    if (session.state.jobs.length >= session.state.maxJobs) {
      completeTarget(session);
      return;
    }
    session.state.stepCount += 1;
    session.state.updatedAt = now().toISOString();

    if (!await discoverCollectionTargets(session) || closed || session.stopRequested) return;
    const previousListImage = session.previousListImage;
    delete session.previousListImage;
    const frame = await observeCollectionFrame(session);
    if (!frame || closed || session.stopRequested) return;
    const list = await verifyCollectionList(session, frame);
    if (!list || closed || session.stopRequested) return;
    const page = await collectVisibleJobs(session, list);
    if (!page || closed || session.stopRequested) return;
    if (previousListImage) {
      if (list === frame && list.imagePath && session.reviewedById.size === page.reviewedBefore && !page.newlyAddedThisStep) {
        if (await checkListBottom(session, list, previousListImage, list.imagePath) || closed || session.stopRequested) return;
      } else {
        session.state.consecutiveBottomCount = 0;
      }
    }
    if (!await reviewPageYield(session, page) || closed || session.stopRequested) return;
    if (!await canContinueScrolling(session) || closed || session.stopRequested) return;
    await scrollCollectionList(session, page.currentList);
  };

  const enqueueStep = (session: InternalSession): Promise<void> => {
    return serialize(session, async () => {
      if (closed) return;
      checkpoint(session);
      const scope = phoneRequestScope.getStore();
      try {
        await phoneRequestScope.run({ owner: session.state.ownerId, ...scope, check: () => {
          scope?.check?.();
          if (closed || session.stopRequested) throw new PhoneUseError("collection_stopped", 409);
          assertCurrent(session);
        } }, () => executeSingleStep(session));
      } catch (error) {
        if (session.stopRequested || closed) return;
        if (!(error instanceof PhoneUseError) || error.code !== "mirror_window_changed") throw error;
        session.state.status = "paused_for_human";
        session.state.phase = "paused_for_human";
        session.state.recoveryPending = true;
        session.state.lastError = error.code;
        session.state.pauseMessage = "iPhone 镜像窗口已变更。请确认原手机并打开目标职位列表后继续。";
        session.state.updatedAt = now().toISOString();
        delete session.state.pauseReason;
        session.state.humanGate = null;
        appendTrace(session, session.state.phase, error.code, session.state.pauseMessage, false);
      }
      // Shutdown leaves the last acknowledged checkpoint resumable.
      if (!closed) checkpoint(session);
    });
  };

  const activateSession = (session: InternalSession, commit: () => void): void => {
    // Acquire the background lease before publishing a running checkpoint.
    const scope = phoneRequestScope.getStore();
    const release = session.state.autoRun ? scope?.retain?.() : undefined;
    try {
      commit();
    } catch (error) {
      release?.();
      throw error;
    }
    if (!session.state.autoRun) return;
    const run = async () => {
      try {
        while (!closed && !session.stopRequested && session.state.status === "running") {
          await authorizePhoneOperation();
          await enqueueStep(session);
        }
      } catch (error) {
        if (!closed && !session.stopRequested && session.state.status === "running") {
          failSession(session, error instanceof Error ? error.message : "collect_failed");
          checkpoint(session);
        }
      }
    };
    const loop = (scope ? phoneRequestScope.run({
      ...scope,
      check: () => {
        scope.check?.();
        if (closed || session.stopRequested) throw new Error("collection_stopped");
      },
    }, run) : run()).finally(() => {
      release?.();
      if (session.autoLoopPromise === loop) {
        session.autoLoopPromise = null;
      }
    });
    session.autoLoopPromise = loop;
  };

  const startCollection: PhoneJobCollector["startCollection"] = async (ownerId, options) => {
    if (options.minMonthlyCny !== undefined && (!Number.isSafeInteger(options.minMonthlyCny) || options.minMonthlyCny <= 0)) throw new PhoneUseError("invalid_salary_threshold", 400);
    let map = ownerSessions.get(ownerId);
    if (!map) {
      map = new Map();
      ownerSessions.set(ownerId, map);
    }

    const ts = now().toISOString();
    const requester = phoneRequestScope.getStore()?.owner;
    const sessionId = options.requestId
      ? phoneCollectionSessionId(requester ?? ownerId, options.requestId)
      : `phone-collect-${randomUUID()}`;
    const maxJobs = Math.min(100, Math.max(1, Math.trunc(options.maxJobs ?? 20)));
    const maxScrolls = Math.min(MAX_SCROLLS, Math.max(1, Math.trunc(options.maxScrolls ?? DEFAULT_SCROLLS)));
    const autoRun = options.autoRun === true;
    const autoNavigate = options.autoNavigate !== false;
    const keyword = options.keyword?.trim() || undefined;
    const preferredStack = keyword && options.preferredStack && supportsPhoneSearchStack(keyword, options.preferredStack)
      ? options.preferredStack : undefined;
    const city = options.city?.trim() || undefined;

    const explicitPlatforms =
      Array.isArray(options.platforms) && options.platforms.length > 0
        ? [...new Set(options.platforms)]
        : undefined;
    const isAllApps = options.allApps === true || (explicitPlatforms !== undefined && explicitPlatforms.length > 1);
    let needsDiscovery = false;
    let platformQueue: PhonePlatform[] = explicitPlatforms ?? [options.platform];

    if (isAllApps && !explicitPlatforms) {
      const statusSnap = await driver.getStatus().catch(() => null);
      const cachedInstalled = (statusSnap?.discoveredApps ?? [])
        .filter((a) => a.installState === "installed")
        .map((a) => a.platform);
      if (cachedInstalled.length > 0) {
        platformQueue = cachedInstalled.includes(options.platform)
          ? [options.platform, ...cachedInstalled.filter((p) => p !== options.platform)]
          : cachedInstalled;
      } else {
        needsDiscovery = true;
        platformQueue = [options.platform];
      }
    }

    const firstPlatform = platformQueue[0] ?? options.platform;
    const platformName = PHONE_PLATFORM_NAMES[firstPlatform];
    const perPlatformMaxJobs = isAllApps
      ? Math.max(5, Math.ceil(maxJobs / Math.max(1, platformQueue.length)))
      : maxJobs;

    const initialTraceDetail = isAllApps
      ? `启动全 App 自动采集（${needsDiscovery ? "先扫描已装 App" : platformQueue.map((p) => PHONE_PLATFORM_NAMES[p]).join(" → ")}）${keyword ? ` · 关键词：${keyword}${city ? ` · ${city}` : ""}` : ""}`
      : `启动 ${platformName} 职位采集${keyword ? `（关键词：${keyword}${city ? ` · ${city}` : ""}）` : ""}`;

    const recalledEpisodes = deps.memory?.recall(ownerId, isAllApps ? "all" : firstPlatform, keyword, city);
    // Pin the selected Android target before any unattended input. A checkpoint must not silently switch phones.
    const inventory = deps.memory ? await (driver.getDiscoveryStatus?.() ?? driver.getStatus()).catch(() => undefined) : undefined;
    const deviceType = options.deviceType ?? inventory?.activeDeviceType ?? undefined;
    const serial = options.serial ?? (deviceType === "android-scrcpy" ? inventory?.androidDevices.find(d => d.state === "device")?.serial : undefined);

    const internal: InternalSession = {
      requester, revision: 0,
      state: {
        criteriaVersion: 1, procedureVersion: PHONE_REVIEW_PROCEDURE_VERSION,
        ...(options.minMonthlyCny !== undefined ? { minMonthlyCny: options.minMonthlyCny } : {}),
        ...(recalledEpisodes?.length ? { recalledEpisodes } : {}),
        sessionId,
        ownerId,
        platform: firstPlatform,
        platformName,
        ...(isAllApps
          ? {
              allApps: true,
              targetPlatforms: [...platformQueue],
              completedPlatforms: [],
              skippedPlatforms: [],
              currentPlatformIndex: 0,
              perPlatformMaxJobs,
            }
          : {}),
        ...(deviceType ? { deviceType } : {}),
        ...(serial ? { serial } : {}),
        status: "running",
        maxJobs,
        openDetail: options.openDetail === true,
        maxScrolls,
        ...(options.maxScrolls === undefined && autoRun && autoNavigate && keyword && !isAllApps
          ? { adaptiveScrollLimit: adaptiveScrollLimit(maxJobs) } : {}),
        autoRun,
        ...(keyword ? { keyword } : {}),
        ...(preferredStack ? { preferredStack } : {}),
        ...(city ? { city } : {}),
        autoNavigate,
        phase: needsDiscovery ? "discovering" : autoNavigate ? "launching_app" : "collecting",
        trace: [
          {
            at: ts,
            phase: "idle",
            action: "session_started",
            detail: initialTraceDetail,
            ok: true,
          },
        ],
        scrollCount: 0,
        stepCount: 0,
        consecutiveBottomCount: 0,
        jobs: [],
        reviewedJobs: [],
        humanGate: null,
        startedAt: ts,
        updatedAt: ts,
      },
      ...(options.visionModel ? { visionModel: options.visionModel } : {}),
      reviewedById: new Map(),
      lastFramePath: undefined,
      consecutiveEmptyScrolls: 0,
      reconnectPolls: 0,
      navigationRetries: 0,
      navigationReady: !autoNavigate,
      searchApplied: !keyword,
      searchQuery: initialPhoneSearchQuery(keyword, preferredStack),
      recentPages: [],
      budgetAdviceCalls: 0,
      triedQueries: new Set(),
      searchAdviceCalls: 0,
      stopRequested: false, resumeGeneration: 0,
      stepChain: Promise.resolve(),
      autoLoopPromise: null,
      allApps: isAllApps,
      needsDiscovery,
      platformQueue,
      currentPlatformIndex: 0,
      currentPlatformJobsCount: 0,
      perPlatformMaxJobs,
    };

    await authorizePhoneOperation();
    if (options.requestId) {
      const existing = lookupSession(ownerId, sessionId);
      if (existing) return { ok: true, session: cloneSessionState(existing.state) };
    }
    if (closed || recovering.has(ownerId) || [...map.values()].some(entry => entry.state.status === "running" || entry.autoLoopPromise)) throw new PhoneUseError("collection_busy", 409);
    activateSession(internal, () => {
      checkpoint(internal);
      remember(map, internal);
    });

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
    if (found.state.status === "running" && !found.state.autoRun) {
      await enqueueStep(found);
    }
    return { ok: true, session: cloneSessionState(found.state) };
  };

  const reviewJob: PhoneJobCollector["reviewJob"] = async (ownerId, sessionId, jobId, action) => {
    const session = lookupSession(ownerId, sessionId);
    if (!session) throw new PhoneUseError("collect_session_not_found", 404);
    // Serialize with the active device step so quota decisions see the same matched set.
    return serialize(session, () => {
      const job = session.reviewedById.get(jobId);
      if (!job?.review) throw new PhoneUseError("collect_job_not_found", 404);
      const exclude = action === "exclude";
      if ((job.review.userExcluded === true) !== exclude) {
        const automatic = assessPhoneJobTarget(job, session.state.keyword, session.state.city, session.state.minMonthlyCny);
        if (!exclude && automatic.status === "matched" && session.state.jobs.length >= session.state.maxJobs) {
          throw new PhoneUseError("collection_match_limit", 409);
        }
        job.review = exclude ? { ...automatic, status: "excluded", userExcluded: true } : automatic;
        session.state.jobs = session.state.reviewedJobs.filter(item => item.review?.status === "matched");
        session.currentPlatformJobsCount = session.state.jobs.filter(item => item.platform === session.state.platform).length;
        session.state.updatedAt = now().toISOString();
        appendTrace(session, session.state.phase, exclude ? "job_excluded_by_user" : "job_review_restored",
          `用户${exclude ? "排除" : "恢复自动判断"}「${job.title}」`, true);
        checkpoint(session, [job]);
      }
      return { ok: true, session: cloneSessionState(session.state) };
    });
  };

  const requireSession = (ownerId: string, sessionId: string) => {
    const session = lookupSession(ownerId, sessionId);
    if (!session) throw new PhoneUseError("collect_session_not_found", 404);
    return session;
  };

  const verifyVersion = (session: InternalSession, expected: number) => {
    if ((session.state.criteriaVersion ?? 1) !== expected) throw new PhoneUseError("criteria_version_conflict", 409);
  };

  const updateCriteria: PhoneJobCollector["updateCriteria"] = async (ownerId, sessionId, expectedVersion, minimum) => {
    const session = requireSession(ownerId, sessionId);
    return serialize(session, () => {
      verifyVersion(session, expectedVersion);
      if (minimum !== null && (!Number.isSafeInteger(minimum) || minimum <= 0)) throw new PhoneUseError("invalid_salary_threshold", 400);
      const { state } = session;
      if (state.minMonthlyCny !== (minimum ?? undefined) || state.procedureVersion !== PHONE_REVIEW_PROCEDURE_VERSION) {
        const previous = state.jobs.length;
        if (minimum === null) delete state.minMonthlyCny;
        else state.minMonthlyCny = minimum;
        state.criteriaVersion = expectedVersion + 1;
        session.recentPages = [];
        state.procedureVersion = PHONE_REVIEW_PROCEDURE_VERSION;
        for (const job of state.reviewedJobs) {
          const result = assessPhoneJobTarget(job, state.keyword, state.city, state.minMonthlyCny);
          job.review = job.review?.userExcluded ? { ...result, status: "excluded", userExcluded: true } : result;
        }
        state.jobs = state.reviewedJobs.filter(job => job.review?.status === "matched");
        session.currentPlatformJobsCount = state.jobs.filter(job => job.platform === state.platform).length;
        state.updatedAt = now().toISOString();
        appendTrace(session, state.phase, "criteria_updated",
          `已按第 ${state.criteriaVersion} 版条件核验 ${state.reviewedJobs.length} 个候选，符合 ${previous} → ${state.jobs.length}`, true);
        checkpoint(session, state.reviewedJobs);
      }
      return { ok: true, session: cloneSessionState(state) };
    });
  };

  const withReviewedJobs: PhoneJobCollector["withReviewedJobs"] = async (ownerId, sessionId, expectedVersion, jobIds, apply) => {
    const session = requireSession(ownerId, sessionId);
    return serialize(session, async () => {
      verifyVersion(session, expectedVersion);
      if (!jobIds.length || new Set(jobIds).size !== jobIds.length) throw new PhoneUseError("invalid_review_selection", 400);
      const jobs = jobIds.map(id => {
        const job = session.reviewedById.get(id);
        if (!job || job.review?.userExcluded || job.review?.status !== "matched" ||
            assessPhoneJobTarget(job, session.state.keyword, session.state.city, session.state.minMonthlyCny).status !== "matched") {
          throw new PhoneUseError("collect_job_not_matched", 409);
        }
        return cloneJob(job);
      });
      const accepted = await apply(jobs);
      assertCurrent(session);
      return accepted;
    });
  };

  const mayResume = (session: InternalSession, generation: number) => !closed && session.resumeGeneration === generation &&
    (session.state.status === "paused_for_human" || session.state.status === "error");

  const verifyRecoveryScreen = async (session: InternalSession, generation: number) => {
    const { state } = session;
    await authorizePhoneOperation();
    if (!mayResume(session, generation)) return false;
    if (!state.deviceType || (state.deviceType === "android-scrcpy" && !state.serial)) {
      state.pauseMessage = "上次任务未确认设备，已保留候选。请在选定设备后开始新任务。";
      return false;
    }
    if (state.deviceType === "android-scrcpy") {
      const inventory = await (driver.getDiscoveryStatus?.() ?? driver.getStatus()).catch(() => undefined);
      if (!mayResume(session, generation)) return false;
      if (!inventory?.androidDevices.some(device => device.state === "device" && device.serial === state.serial)) {
        state.pauseMessage = "原 Android 设备尚未连接，重新连接后可继续。";
        return false;
      }
    }
    const view = await driver.observe({ deviceType: state.deviceType, serial: state.serial, platform: state.platform });
    await authorizePhoneOperation();
    if (!mayResume(session, generation)) return false;
    const page = classifyScreenState(view.blocks, state.platform, view.cards.length);
    state.screenState = page.state;
    if (view.humanGate || page.humanGate) {
      pauseSessionForHuman(session, (view.humanGate ?? page.humanGate)!);
      return false;
    }
    if (!view.ok || (view.deviceType && view.deviceType !== state.deviceType) ||
        page.state !== "target_app_job_list" || page.detectedPlatform !== state.platform) {
      state.pauseMessage = `请在原设备上返回${state.platformName}职位列表后继续，已保留上次核验结果。`;
      return false;
    }
    return true;
  };

  const resumeCollection: PhoneJobCollector["resumeCollection"] = async (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    if (!found) {
      throw new PhoneUseError("collect_session_not_found", 404);
    }
    // A pause or stop invalidates even retries waiting for the previous
    // loop, an owner lease, or a device observation.
    const generation = found.resumeGeneration;
    if (found.state.status !== "running") await found.autoLoopPromise;
    return serialize(found, async () => {
      if (mayResume(found, generation)) {
        if ([...(ownerSessions.get(ownerId)?.values() ?? [])].some(
          (entry) => entry !== found && (entry.state.status === "running" || entry.autoLoopPromise),
        )) {
          throw new PhoneUseError("collection_busy", 409);
        }
        if (recovering.has(ownerId)) throw new PhoneUseError("collection_busy", 409);
        recovering.add(ownerId);
        try {
          if (found.state.recoveryPending && !(await verifyRecoveryScreen(found, generation))) {
            if (mayResume(found, generation)) checkpoint(found);
            return { ok: true, session: cloneSessionState(found.state) };
          }
          await authorizePhoneOperation();
        } finally { recovering.delete(ownerId); }
        if (!mayResume(found, generation)) return { ok: true, session: cloneSessionState(found.state) };
        activateSession(found, () => {
          const { state } = found;
          if (state.recoveryPending) {
            // A prior tap might already have opened a different job. Never reuse the old bounding box or detail frame.
            delete state.pendingDetailJobId;
            delete state.recoveryPending;
            found.navigationReady = !state.autoNavigate || !state.keyword;
            found.searchApplied = !state.keyword;
          }
          found.stopRequested = false;
          delete found.previousListImage;
          state.consecutiveBottomCount = 0;
          found.navigationRetries = 0;
          found.reconnectPolls = 0;
          found.state.status = "running";
          found.state.phase = found.navigationReady ? "collecting" : "launching_app";
          found.state.humanGate = null;
          delete found.state.pauseReason;
          delete found.state.pauseMessage;
          delete found.state.lastError;
          delete found.state.finishedAt;
          found.state.updatedAt = now().toISOString();
          appendTrace(found, found.state.phase, "session_resumed", "人工处理完成，继续采集", true);
          checkpoint(found);
        });
      }
      return { ok: true, session: cloneSessionState(found.state) };
    });
  };

  const pauseCollection: PhoneJobCollector["pauseCollection"] = async (ownerId, sessionId) => {
    const session = lookupSession(ownerId, sessionId);
    if (!session) throw new PhoneUseError("collect_session_not_found", 404);
    session.resumeGeneration++;
    if (session.state.status === "running") {
      // Block all subsequent device commands before waiting for the current one to drain.
      session.stopRequested = true;
      await session.stepChain;
      await session.autoLoopPromise;
      if (session.state.status === "running") {
        session.navigationReady = !session.state.autoNavigate;
        session.searchApplied = !session.state.keyword;
        session.lastFramePath = undefined;
        session.state.phase = "paused_for_human";
        session.state.status = "paused_for_human";
        session.state.humanGate = null;
        delete session.state.pauseReason;
        session.state.pauseMessage = "已暂停手机操作。继续时将重新确认当前页面，保留本轮结果。";
        session.state.updatedAt = now().toISOString();
        appendTrace(session, "paused_for_human", "session_paused", session.state.pauseMessage, true);
        checkpoint(session);
      }
    }
    return { ok: true, session: cloneSessionState(session.state) };
  };

  const stopCollection: PhoneJobCollector["stopCollection"] = async (ownerId, sessionId) => {
    const found = lookupSession(ownerId, sessionId);
    if (!found) {
      throw new PhoneUseError("collect_session_not_found", 404);
    }
    found.resumeGeneration++;
    found.stopRequested = true;
    if (found.state.status === "running" || found.state.status === "paused_for_human" || found.state.status === "error") {
      stopSessionState(found);
    }
    await found.stepChain;
    await found.autoLoopPromise;
    checkpoint(found);
    return { ok: true, session: cloneSessionState(found.state) };
  };

  const close = async (): Promise<void> => {
    closed = true;
    const pendingLoops: Promise<void>[] = [];
    for (const map of ownerSessions.values()) {
      for (const s of map.values()) {
        s.stopRequested = true;
        if (s.autoLoopPromise) pendingLoops.push(s.autoLoopPromise);
        pendingLoops.push(s.stepChain);
      }
    }
    await Promise.allSettled(pendingLoops);

  };

  return {
    startCollection,
    getCollectionStatus,
    getCollectionProgress(ownerId, sessionId) {
      const found = lookupSession(ownerId, sessionId);
      return found ? projectPhoneCollectionAgUi(found.state) : null;
    },
    stepCollection,
    reviewJob,
    updateCriteria,
    withReviewedJobs,
    pauseCollection,
    resumeCollection,
    stopCollection,
    close,
  };
}
